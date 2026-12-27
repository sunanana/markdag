// Markdown の本文からアウトラインの木を組む。
// 最上位のブロックのうち見出し、リスト、表、コード、画像だけの段落をノードにする。見出しは直近の自分より浅い見出しの子に、
// ほかは最後に開いた見出しの子になり、項目の直下のリストはその項目の子になる。1 つの親の子は段 (見出しの深さ、ブロック、リスト、
// 項目の順) をそろえ、上位の段の子が来たらそれまでの子を捨てる。組んだあと内容の空の包みを子で置き換え、ルートの内容が空なら
// frontmatter の title で補う。
// ノードの内容の HTML は HTML の層が markdown-it と同じ形で書き、行の範囲 (data-lines) もその層のトークンの map から取る。
// 見出しの行のあと空行だけをはさんで続く引用ブロックは、見出しの詳細の候補として見出しの parts に足す (2026-10-04)。
use std::cmp::Ordering;
use std::sync::LazyLock;

use comrak::arena_tree::NodeEdge;
use comrak::nodes::{AstNode, ListType, NodeValue};
use comrak::{Arena, parse_document};
use regex::Regex;

use super::html::{Kind, Tokens, magic_comment};
use super::icon_marks::{IconMark, icons_declared};
use super::inline_marks::comrak_options;
use crate::limits::MAX_NESTING;
use crate::model::util::{JsValue, js_to_string, to_u32};
use crate::types::{LineRange, ParsedFeatures};

// 組み立てのはじめに置くルートの包み (内容の空のノード) の添字
const ROOT: usize = 0;

// 折りたたみの印 (`<!-- markdag: fold -->` の中身)。両方あれば foldAll をとる
const FOLD: &str = "fold";
const FOLD_ALL: &str = "foldAll";

// 子の段。上位から見出しの深さ 1〜6、ブロック (表、コード、画像)、リスト、項目の順で、派生した順序で比べる
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    Heading(u8),
    Block,
    List,
    Item,
}

/// ツリーのノードになったブロックの種類。Heading は見出しの深さ (1〜6)、Ul と Ol はリスト (番号付きなら区切りが `.` でも `)` でも Ol)、
/// Li は項目、Table は表、Pre はコード (フェンスと字下げ)、Img は画像だけの段落 (要素になる子が画像か生の img のタグ 1 つだけ)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BlockTag {
    Heading(u8),
    Ul,
    Ol,
    Li,
    Table,
    Pre,
    Img,
}

/// アウトラインの木のノード。内容と子のほかに、ノードの列にするときに読む欄 (tag、lines、fold) を持つ
#[derive(Debug, Clone)]
pub(super) struct OutlineTree {
    /// ノードの内容の HTML。末尾の ASCII の空白だけを削る (NBSP や全角空白、項目の頭の改行は残る)。
    /// 見出しはその文字、項目は最初の入れ子のリストより前のブロック (番号付きの項目は頭に「番号. 」。入れ子のリストより後ろのブロックは入らない)、
    /// 表、コード、画像はその要素。リストとルートの包みは空で、畳んだあとのルートが空なら frontmatter の title を入れる。
    /// 見出しと項目の最初の段落の頭の `[ ] ` と `[x] ` は checkbox の絵にしてあり、見出しと詰まったリストの項目の直下の段落の magic comment は取り除いてある
    pub(super) content: String,
    pub(super) children: Vec<OutlineTree>,
    /// ノードになったブロックの種類。行の範囲も番号も持たないノードは None で、今の入力では、畳んだあとも残ったルートの包み
    /// (子が 0 か 2 つ以上) だけがそうなる
    pub(super) tag: Option<BlockTag>,
    /// 文書の全体での行の範囲 (本文の行に frontmatter の行数を足したもの)。項目は次の項目の手前まで (最後の項目は後ろに続く空行を含む)、
    /// リストは最初の項目の始まりから最後の項目の終わりまで、字下げのコードは最後の空でない行まで。ほかはブロックの原文の行のまま
    /// (下線の見出しは下線の行まで、画像は段落の範囲)。範囲を持たないルートの包みは None
    pub(super) lines: Option<LineRange>,
    /// 本文の magic comment (`<!-- markdag: fold -->` か `<!-- markdag: foldAll -->`) で書いた折りたたみの指定。
    /// foldAll があれば 2、fold があれば 1、どちらもなければ 0。印を持つのは見出し (見出しの行) と項目 (最初の入れ子のリストより前。
    /// ゆるいリストの段落の中の印は読まない) だけで、ほかのノードは 0
    pub(super) fold: u8,
    /// 内容を、項目の直下の Markdown の引用ブロック (詳細の候補。AST の BlockQuote) の前後で分けたもの。
    /// 項目 (li) で引用ブロックがあるときだけ持ち、つなげると trimEnd の前の内容になる。
    /// 見出しは、見出しの行のあと空行だけをはさんで続く引用ブロックがあるときだけ持ち、見出しの内容のあとにその引用ブロックを並べたもの
    /// (content は見出しの内容だけのまま。詳細は markdag キーのある文書だけが読む)。それ以外は空
    pub(super) parts: Vec<ContentPart>,
    /// 名前 (refText) を持てるか。名前は 1 行目の文字で、1 行目が空の項目と、見出しの直下の表とコードのノード
    /// (ラベルの行を持てない) は持たない (A-219)
    pub(super) named: bool,
    /// `ol > li` の、内容の前に付けた番号 (開始の番号 + それまでの項目の数)。ほかは None。書き換えの層が原文の番号を図にそろえるのに読む
    pub(super) list_number: Option<u64>,
    /// 項目が入っていた Markdown のリスト (文書の中で 1 つずつ違う番号)。項目でなければ None。
    /// 項目が 1 つのリストの包みは畳むので、ツリーの形からは、隣り合う項目が同じリストのものだったかが分からない
    pub(super) list: Option<u32>,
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

/// 本文を解析した結果: アウトラインの木と、数式やコードを含むか
#[derive(Debug)]
pub(super) struct Outline {
    pub(super) root: OutlineTree,
    pub(super) features: ParsedFeatures,
    /// 本文から印として取り出した `:alias:` (書き出した順)。文書が markdag.icons を書いていなければ空
    pub(super) icon_marks: Vec<IconMark>,
}

/// frontmatter を除いた本文を読み、アウトラインのツリーと、数式とコードの有無と、印にした `:alias:` を返す。
/// frontmatter_lines はノードの行の範囲をずらす数、frontmatter は読めた値 (読めなければ None。title でルートの空の内容を補い、
/// icons の宣言を見る)。first_line_rule は文書が markdag キーを持つかで、真のときだけ、ノードの 1 行目を文字として読み、
/// 1 行目が空の項目を名前なしにし、`:alias:` を印にする
pub(super) fn build_outline<'a>(
    arena: &'a Arena<'a>,
    body: &str,
    frontmatter_lines: usize,
    frontmatter: Option<&JsValue>,
    first_line_rule: bool,
) -> Outline {
    let body = normalize_source(body);
    let (document, text, _) = parse_outline_body(arena, &body, first_line_rule);
    // トークンにする前に、上限を越える入れ子の節を AST から切り離す (トークンの組み立ては入れ子をたどって再帰する)。
    // 切り離した節はツリーにも features にも出ない。診断は model 層が原文から出す
    for node in too_deep_nodes(document) {
        node.detach();
    }
    let icons = first_line_rule && icons_declared(frontmatter);
    let tokens = Tokens::build(document, &text, frontmatter_lines, icons);
    let mut builder = Builder {
        tokens: &tokens,
        nodes: vec![Draft {
            named: true,
            ..Draft::default()
        }],
        first_line_rule,
    };
    builder.read_blocks(document);
    let mut root = builder.finish();
    if root.content.is_empty() {
        root.content = title_of(frontmatter);
    }
    Outline {
        root,
        features: features_of(document),
        icon_marks: tokens.take_icon_marks(),
    }
}

/// 本文 (normalize_source を当てたもの) を comrak で読む。アウトラインの組み立てと、model 層が原文から出す本文の診断が同じ読み方をする
pub(super) fn parse_body<'a>(arena: &'a Arena<'a>, body: &str) -> &'a AstNode<'a> {
    parse_document(arena, body, &comrak_options())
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
/// ブロックに読まれないように逃がすかと、項目の 1 行目に記号を書けるか (段落の書き始めか) を決めるのに使う
pub(crate) fn line_block(text: &str) -> LineBlock {
    let arena = Arena::new();
    let document = parse_body(&arena, &normalize_source(text));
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

// ノードの内容の末尾の ASCII の空白 (空白、タブ、LF、VT、FF、CR) を削る。NBSP や全角空白は残し、先頭は削らない
fn trim_end_ascii(html: &str) -> &str {
    html.trim_end_matches([' ', '\t', '\n', '\u{0B}', '\u{0C}', '\r'])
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

// 組み立て中のノード。子は Builder の nodes の添字で持ち、畳んでから OutlineTree にする
#[derive(Debug, Default)]
struct Draft {
    // ノードの内容の HTML (末尾の空白を削ったもの)。OutlineTree の content になる
    html: String,
    tag: Option<BlockTag>,
    lines: Option<LineRange>,
    fold: u8,
    parts: Vec<ContentPart>,
    named: bool,
    list_number: Option<u64>,
    list: Option<u32>,
    children: Vec<usize>,
    // 子の段。最初に足した子で決まり、上位の段の子が来たら変わる
    child_rank: Option<Rank>,
}

// 見出しとリストからツリーを組む状態。nodes の ROOT 番はルートの包み。
// 段の規則で捨てたノードも nodes には残る (親の子の並びから外れ、ツリーからたどれなくなるだけ)
struct Builder<'t, 'a, 's> {
    tokens: &'t Tokens<'a, 's>,
    nodes: Vec<Draft>,
    // ノードの 1 行目の規則で読む文書か (項目が名前を持てるかに効く)
    first_line_rule: bool,
}

// リストを読む残りの仕事。深い入れ子でも再帰しないよう積んでおき、文書の順に取り出す
enum Pending<'a> {
    List {
        parent: usize,
        list: &'a AstNode<'a>,
    },
    Item {
        list: usize,
        item: &'a AstNode<'a>,
        number: Option<u64>,
    },
}

impl<'a> Builder<'_, 'a, '_> {
    // 最上位のブロックを上から読む。見出しは開いている見出しのうち自分より浅い最後のものの子に、表、コード、画像、リストは
    // 最後に開いた見出しの子にする (なければルートの包み)。ほかのブロックはノードにせず、中も読まない。
    // 見出しのあと空行だけをはさんで続く引用ブロックは、その見出しの詳細にする (ノードにはしない)
    fn read_blocks(&mut self, document: &'a AstNode<'a>) {
        // 開いている見出しの (深さ, ノード)。後ろほど新しい
        let mut open: Vec<(u8, usize)> = Vec::new();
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
                while open.last().is_some_and(|&(depth, _)| depth >= level) {
                    open.pop();
                }
                let parent = open.last().map_or(ROOT, |&(_, parent)| parent);
                self.attach(parent, node, Rank::Heading(level));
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
                self.attach(parent, node, Rank::Block);
            }
        }
    }

    // 見出しのノード。内容と印は、見出しの開きのトークンの次のインラインのトークンから取る
    fn heading(&mut self, heading: &'a AstNode<'a>, level: u8) -> Option<usize> {
        let (open, _) = self.tokens.range_of(heading)?;
        let inline = self
            .tokens
            .toks
            .get(open + 1)
            .filter(|tok| tok.kind == Kind::Inline);
        let draft = Draft {
            html: inline
                .map_or("", |tok| trim_end_ascii(&tok.content))
                .to_string(),
            tag: Some(BlockTag::Heading(level)),
            lines: self.lines_of(heading),
            fold: inline.map_or(0, |tok| fold_of(&tok.comments)),
            named: true,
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
    }

    // ノードを nodes に足して添字を返す。行の範囲も番号も持たないノードは要素の種類を持たない
    fn push(&mut self, mut draft: Draft) -> usize {
        if draft.lines.is_none() && draft.list_number.is_none() {
            draft.tag = None;
        }
        self.nodes.push(draft);
        self.nodes.len() - 1
    }

    fn lines_of(&self, block: &'a AstNode<'a>) -> Option<LineRange> {
        self.tokens
            .map_of_node(block)
            .map(|(start, end)| LineRange {
                start: to_u32(start),
                end: to_u32(end),
            })
    }

    // 親に子を足す。1 つの親の子は同じ段にそろえる: 最初の子の段がその親の子の段になり、上位の段の子が来たら
    // それまでの子を捨ててその子から並べ直し、下位の段の子は足さない
    fn attach(&mut self, parent: usize, child: usize, rank: Rank) {
        let Some(node) = self.nodes.get_mut(parent) else {
            return;
        };
        match node.child_rank.map(|current| rank.cmp(&current)) {
            Some(Ordering::Greater) => {}
            Some(Ordering::Equal) => node.children.push(child),
            Some(Ordering::Less) | None => {
                node.child_rank = Some(rank);
                node.children = vec![child];
            }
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
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // リストと、その項目と、項目の直下の入れ子のリストを文書の順に足す。入れ子のリストはすべてリストの段なので、項目の子に全部残る
    fn add_list(&mut self, parent: usize, list: &'a AstNode<'a>) {
        let mut pending = vec![Pending::List { parent, list }];
        while let Some(work) = pending.pop() {
            match work {
                Pending::List { parent, list } => {
                    let NodeValue::List(info) = list.data().value else {
                        continue;
                    };
                    let Some(node) = self.list(list, info.list_type) else {
                        continue;
                    };
                    self.attach(parent, node, Rank::List);
                    // 番号は開始の番号 (最初の項目に書いた数) + リストの中での項目の順。2 つ目からの項目に書いた数は見ない
                    let numbered = info.list_type == ListType::Ordered;
                    let items: Vec<Pending<'a>> = list
                        .children()
                        .enumerate()
                        .map(|(order, item)| Pending::Item {
                            list: node,
                            item,
                            number: numbered.then(|| info.start as u64 + order as u64),
                        })
                        .collect();
                    pending.extend(items.into_iter().rev());
                }
                Pending::Item { list, item, number } => {
                    let Some(node) = self.item(item, number, list) else {
                        continue;
                    };
                    self.attach(list, node, Rank::Item);
                    let nested: Vec<Pending<'a>> = item
                        .children()
                        .filter(|child| matches!(child.data().value, NodeValue::List(_)))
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

    // リストのノード。内容は空で、子は項目
    fn list(&mut self, list: &'a AstNode<'a>, list_type: ListType) -> Option<usize> {
        self.tokens.range_of(list)?;
        let tag = if list_type == ListType::Ordered {
            BlockTag::Ol
        } else {
            BlockTag::Ul
        };
        let draft = Draft {
            tag: Some(tag),
            lines: self.lines_of(list),
            named: true,
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // 項目のノード。内容は、開きのトークンの直後に改行を書くならその改行と、開きの次から最初の入れ子のリストの手前
    // (なければ閉じの手前) までの書き出し。番号付きの項目は、末尾の空白を削ったあとで前に「番号. 」を付ける。list はリストのノードの添字
    fn item(&mut self, item: &'a AstNode<'a>, number: Option<u64>, list: usize) -> Option<usize> {
        let (open, close) = self.tokens.range_of(item)?;
        let from = open + 1;
        let stop = item
            .children()
            .find(|child| matches!(child.data().value, NodeValue::List(_)))
            .and_then(|nested| self.tokens.range_of(nested))
            .map_or(close, |(nested_open, _)| nested_open);
        let lead = if self.tokens.open_needs_lf(open) {
            "\n"
        } else {
            ""
        };
        let prefix = number
            .map(|number| format!("{number}. "))
            .unwrap_or_default();
        let body = format!("{lead}{}", self.tokens.render_range(from, stop));
        let draft = Draft {
            html: format!("{prefix}{}", trim_end_ascii(&body)),
            tag: Some(BlockTag::Li),
            lines: self.lines_of(item),
            fold: fold_of(&self.tokens.comments_in(from, stop)),
            parts: self.content_parts(item, from, stop, &format!("{prefix}{lead}")),
            named: !self.first_line_rule || item_first_line_filled(item),
            list_number: number,
            list: Some(to_u32(list)),
            ..Draft::default()
        };
        Some(self.push(draft))
    }

    // 項目の内容 (トークンの区間 [from, stop)) を、項目の直下の引用ブロックの前後で分ける。引用ブロックは入れ子のリストより前のものだけが内容に入る。
    // DOM の `:scope > blockquote[data-lines]` にあたるのは Markdown の引用ブロックだけ (生の HTML の blockquote は data-lines を持たない)。
    // head は内容の先頭に付く文字 (`ol > li` の番号と `<li>` の直後の改行)。引用ブロックがなければ空
    // 閉じていない生の HTML (`<div>` だけの行など) のあとの引用ブロックが DOM でその要素の中に入るかは、詳細の切り分けの側が見る
    fn content_parts(
        &self,
        item: &'a AstNode<'a>,
        from: usize,
        stop: usize,
        head: &str,
    ) -> Vec<ContentPart> {
        let quotes: Vec<((usize, usize), Option<LineRange>)> = item
            .children()
            .take_while(|child| !matches!(child.data().value, NodeValue::List(_)))
            .filter(|child| matches!(child.data().value, NodeValue::BlockQuote))
            .filter_map(|child| Some((self.tokens.range_of(child)?, self.lines_of(child))))
            .collect();
        if quotes.is_empty() {
            return Vec::new();
        }
        let mut parts = Vec::with_capacity(quotes.len() * 2 + 1);
        let mut outside = head.to_string();
        let mut cursor = from;
        for ((open, close), lines) in quotes {
            outside.push_str(&self.tokens.render_range(cursor, open));
            parts.push(ContentPart::Html(std::mem::take(&mut outside)));
            parts.push(ContentPart::Quote {
                open: self.tokens.render_range(open, open + 1),
                inner: self.tokens.render_range(open + 1, close),
                close: self.tokens.render_range(close, close + 1),
                lines,
            });
            cursor = close + 1;
        }
        outside.push_str(&self.tokens.render_range(cursor, stop));
        parts.push(ContentPart::Html(outside));
        parts
    }

    // 内容の空の包みを畳んでから、添字で持った子をたどって OutlineTree にする。子を親より先に作るので再帰しない
    fn finish(self) -> OutlineTree {
        let mut nodes = self.nodes;
        let root = collapse_wrappers(&mut nodes, ROOT);
        // 先行順 (親が子より前) に並べ、逆から作る
        let mut order = Vec::new();
        let mut stack = vec![root];
        while let Some(index) = stack.pop() {
            order.push(index);
            if let Some(node) = nodes.get(index) {
                stack.extend(node.children.iter().copied());
            }
        }
        let mut built: Vec<Option<OutlineTree>> = nodes.iter().map(|_| None).collect();
        for index in order.into_iter().rev() {
            let Some(draft) = nodes.get_mut(index).map(std::mem::take) else {
                continue;
            };
            let children = draft
                .children
                .iter()
                .filter_map(|&child| built.get_mut(child).and_then(Option::take))
                .collect();
            if let Some(slot) = built.get_mut(index) {
                *slot = Some(OutlineTree {
                    content: draft.html,
                    children,
                    tag: draft.tag,
                    lines: draft.lines,
                    fold: draft.fold,
                    parts: draft.parts,
                    named: draft.named,
                    list_number: draft.list_number,
                    list: draft.list,
                });
            }
        }
        // ルートの添字はいつも nodes の中にあるので、else には来ない
        built
            .get_mut(root)
            .and_then(Option::take)
            .unwrap_or_else(|| OutlineTree {
                content: String::new(),
                children: Vec::new(),
                tag: None,
                lines: None,
                fold: 0,
                parts: Vec::new(),
                named: true,
                list_number: None,
                list: None,
            })
    }
}

/// 項目が名前を持てるか (A-219)。名前は 1 行目の文字なので、1 行目 (記号の行) が空の項目だけが持たない
fn item_first_line_filled<'a>(item: &'a AstNode<'a>) -> bool {
    item.first_child()
        .is_some_and(|first| first.data().sourcepos.start.line == item.data().sourcepos.start.line)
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

// 項目の 1 行目がブロックの書き始めでありうるか (読み直す前の安い絞り込み)。記号のあとが、ブロックを始めうる字、
// 表の区切りの | を含む文字、字下げのコードになる 5 桁以上の空白かタブのどれか
pub(super) static FIRST_LINE_BLOCK_CANDIDATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?m)^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])(?:\t| {5,}|[ \t]+(?:[`~<>#*+_=0-9-]|[^\n]*\|))",
    )
    .expect("固定の正規表現")
});

/// 本文 (normalize_source を当てたもの) を読む。ノードの項目の 1 行目がブロックの書き始めなら、その行を文字として読むよう
/// 書き換えて読み直す (A-219。2 行目以降はそれだけでブロックになるかで決まる)。読んだあと、ノードの 1 行目の生の HTML を文字にする。
/// 戻り値は AST、読んだ本文 (書き換えたもの)、書き換えた項目の 1 行目 (block-on-first-line の診断に使う)。
/// rule が偽 (markdag の記法を読まない文書) なら、書き換えずに読んだまま返す
pub(super) fn parse_outline_body<'a>(
    arena: &'a Arena<'a>,
    body: &str,
    rule: bool,
) -> (&'a AstNode<'a>, String, Vec<FirstLineBlock>) {
    let mut text = body.to_string();
    let mut document = parse_body(arena, &text);
    let mut found: Vec<FirstLineBlock> = Vec::new();
    if !rule {
        return (document, text, found);
    }
    if FIRST_LINE_BLOCK_CANDIDATE.is_match(&text) {
        // 書き換えで前のブロックが閉じると、後ろの行が新しい項目の 1 行目になりうるので、なくなるまで繰り返す。
        // 1 回ごとに書き換えていない行が 1 つ以上減るので、行の数より多くは回らない
        for _ in 0..=text.matches('\n').count() {
            let blocks = first_line_blocks(document, &text);
            if blocks.is_empty() {
                break;
            }
            text = rewrite_first_lines(&text, &blocks);
            document = parse_body(arena, &text);
            found.extend(blocks);
        }
    }
    literal_first_lines(document);
    (document, text, found)
}

// ノードになる項目 (文書の直下から、リストと項目だけを通ってたどれる項目) を文書の順に返す。引用などの中の項目はノードでない。
// 深い入れ子でも再帰しないよう、木を反復でたどる
fn node_items<'a>(document: &'a AstNode<'a>) -> Vec<&'a AstNode<'a>> {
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

// ノードの項目のうち、1 行目がブロック (表、コード、HTML のブロック、引用、ATX の見出し、区切り線、入れ子のリスト) で始まるもの。
// 下線の見出し (`- a` の次の行が `---`) は 1 行目が文字なので含めない。magic comment だけの HTML のブロックは印なので含めない
fn first_line_blocks<'a>(document: &'a AstNode<'a>, text: &str) -> Vec<FirstLineBlock> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut blocks = Vec::new();
    for item in node_items(document) {
        let Some(first) = item.first_child() else {
            continue;
        };
        let start = first.data().sourcepos.start;
        if start.line != item.data().sourcepos.start.line {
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
            | NodeValue::ThematicBreak
            | NodeValue::List(_) => FirstLineKind::Other,
            _ => continue,
        };
        let line = lines
            .get(start.line.saturating_sub(1))
            .copied()
            .unwrap_or("");
        let byte = start.column.saturating_sub(1).min(line.len());
        // TODO(port): Rust 側の不到達 (comrak の桁は文字の境界)。境界でなければ行の頭から数える
        let (before, rest) = (
            line.get(..byte).unwrap_or(""),
            line.get(byte..).unwrap_or(line),
        );
        blocks.push(FirstLineBlock {
            line: start.line,
            column: before.chars().count() + 1,
            length: rest.trim_end_matches([' ', '\t']).chars().count(),
            byte,
            kind,
        });
    }
    blocks
}

// 書き換えた本文。行の数は変えない (data-lines と行番号はそのまま)。桁は書き換えた行だけで変わる
fn rewrite_first_lines(text: &str, blocks: &[FirstLineBlock]) -> String {
    let mut lines: Vec<String> = text.split('\n').map(str::to_string).collect();
    for block in blocks {
        let index = block.line.saturating_sub(1);
        match block.kind {
            // 見出しの行のすぐ下の区切りの行を文字にすると、表にならない (区切りの行はそれだけでは表にならない)
            FirstLineKind::Table => {
                if let Some(next) = lines.get_mut(index + 1) {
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
// 1 行目は最初の改行まで。magic comment (`<!-- markdag: fold -->`) は折りたたみの印なので残す
fn literal_first_lines<'a>(document: &'a AstNode<'a>) {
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
            && first.data().sourcepos.start.line == item.data().sourcepos.start.line
        {
            blocks.push(first);
        }
    }
    for block in blocks {
        let mut raw: Vec<&'a AstNode<'a>> = Vec::new();
        for node in block.descendants().skip(1) {
            match &node.data().value {
                NodeValue::SoftBreak | NodeValue::LineBreak => break,
                NodeValue::HtmlInline(literal) if magic_comment(literal).is_none() => {
                    raw.push(node)
                }
                _ => {}
            }
        }
        for node in raw {
            let mut data = node.data_mut();
            if let NodeValue::HtmlInline(literal) = &data.value {
                data.value = NodeValue::Text(literal.clone().into());
            }
        }
    }
}

// 生の HTML のインラインが img の開きのタグか。`<` のすぐ後の ASCII の英数字の並び (要素名) を、大文字と小文字を区別せずに見る
fn is_img_tag(literal: &str) -> bool {
    literal.strip_prefix('<').is_some_and(|rest| {
        rest.split(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case("img"))
    })
}

// 内容の空の包みを畳む。root から、(a) 内容が空で子がちょうど 1 つのノードをその子で置き換え、(b) 子がちょうど 1 つで
// その子の内容が空なら孫の並びを子にし、(c) 子のそれぞれにも (a) から同じことをする。子が 2 つ以上の空のノードは残る。
// 置き換えでは子の値をそのまま使い、外したノードの値 (行の範囲、印など) は捨てる。畳んだあとのルートの添字を返す
fn collapse_wrappers(nodes: &mut [Draft], root: usize) -> usize {
    let root = through_wrappers(nodes, root);
    let mut stack = vec![root];
    while let Some(index) = stack.pop() {
        while let Some(&[only]) = nodes.get(index).map(|node| node.children.as_slice())
            && let Some(child) = nodes.get_mut(only)
            && child.html.is_empty()
        {
            let grandchildren = std::mem::take(&mut child.children);
            if let Some(node) = nodes.get_mut(index) {
                node.children = grandchildren;
            }
        }
        let Some(node) = nodes.get_mut(index) else {
            continue;
        };
        let children: Vec<usize> = std::mem::take(&mut node.children)
            .into_iter()
            .map(|child| through_wrappers(nodes, child))
            .collect();
        stack.extend(children.iter().copied());
        if let Some(node) = nodes.get_mut(index) {
            node.children = children;
        }
    }
    root
}

// 内容が空で子がちょうど 1 つのノードを、その子で置き換えていった先の添字
fn through_wrappers(nodes: &[Draft], mut index: usize) -> usize {
    while let Some(node) = nodes.get(index)
        && node.html.is_empty()
        && let [only] = node.children[..]
    {
        index = only;
    }
    index
}

#[cfg(test)]
mod tests {
    use super::*;
    use indexmap::IndexMap;
    use serde_json::{Value, json};

    fn tag_name(tag: BlockTag) -> String {
        match tag {
            BlockTag::Heading(level) => format!("h{level}"),
            BlockTag::Ul => "ul".to_string(),
            BlockTag::Ol => "ol".to_string(),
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
        shape(&build_outline(&arena, body, 0, None, false).root)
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
        shape(&build_outline(&arena, body, lines, Some(&JsValue::Object(map)), false).root)
    }

    fn parse(expected: &str) -> Value {
        serde_json::from_str(expected).unwrap()
    }

    // 見出しは自分より浅い直近の見出しの子になる (h1 の下の h3 と h2 は兄弟)
    #[test]
    fn outline_nests_by_heading_depth() {
        let expected = r##"{"content": "", "tag": null, "lines": null, "fold": 0, "children": [{"content": "A", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "B", "tag": "h2", "lines": "4,5", "fold": 0, "children": []}]}, {"content": "D", "tag": "h1", "lines": "6,7", "fold": 0, "children": []}]}"##;
        assert_eq!(outline_of("# A\n\n### C\n\n## B\n\n# D\n"), parse(expected));
    }

    // 内容の空のルートは、子が 1 つならその子に置き換わる
    #[test]
    fn outline_single_root_heading_replaces_empty_root() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "h2", "lines": "2,3", "fold": 0, "children": [{"content": "b", "tag": "h3", "lines": "4,5", "fold": 0, "children": []}]}]}"##;
        assert_eq!(outline_of("# R\n\n## a\n\n### b\n"), parse(expected));
    }

    // 最後の項目は後に続く空行まで、リストの容器のノードは子が 1 つなので畳まれる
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

    // li の内容は最初の入れ子のリストより前まで。入れ子のリストが 2 つなら空の容器のノードが残る
    #[test]
    fn outline_item_content_stops_before_nested_list() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "\n<p data-lines=\"2,4\">a<br>\nline2</p>", "tag": "li", "lines": "2,9", "fold": 0, "children": [{"content": "", "tag": "ul", "lines": "4,7", "fold": 0, "children": [{"content": "b", "tag": "li", "lines": "4,5", "fold": 0, "children": []}, {"content": "c", "tag": "li", "lines": "5,7", "fold": 0, "children": []}]}, {"content": "d", "tag": "li", "lines": "8,9", "fold": 0, "children": []}]}]}"##;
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

    // 表のあとのリストは捨てられ (level が大きい)、見出しより前の画像は見出しが来ると捨てられる (level が小さい子で作り直す)
    #[test]
    fn outline_first_child_level_wins_and_smaller_level_resets() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "2,3", "fold": 0, "children": [{"content": "kept", "tag": "h2", "lines": "10,11", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("![x](a.png)\n\n# R\n\n| a |\n|---|\n| b |\n\n- lost\n\n## kept\n"),
            parse(expected)
        );
    }

    // magic comment は見出しと詰まった項目の最上位のコメントだけ。ゆるい項目の段落の中のコメントは取り出さない
    #[test]
    fn outline_fold_magic_comment_on_heading_and_items() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "a", "tag": "h2", "lines": "2,3", "fold": 1, "children": [{"content": "\n<p data-lines=\"4,5\">b <!-- markdag: foldAll --></p>", "tag": "li", "lines": "4,5", "fold": 0, "children": []}, {"content": "\n<p data-lines=\"5,6\">c</p>", "tag": "li", "lines": "5,7", "fold": 1, "children": []}, {"content": "\n<p data-lines=\"7,8\">d</p>\n<p data-lines=\"9,10\">e <!-- markdag: fold --></p>", "tag": "li", "lines": "7,10", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of(
                "# R\n\n## a <!-- markdag: fold -->\n\n- b <!-- markdag: foldAll -->\n- c\n  <!-- markdag: fold -->\n- d\n\n  e <!-- markdag: fold -->\n"
            ),
            parse(expected)
        );
    }

    // ol > li は開始の番号 + それまでの項目の数を内容の前に付ける
    #[test]
    fn outline_ordered_list_numbers_from_start() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "3. \n<p data-lines=\"2,3\">a</p>", "tag": "li", "lines": "2,3", "fold": 0, "children": []}, {"content": "4. \n<p data-lines=\"3,4\">b</p>", "tag": "li", "lines": "3,7", "fold": 0, "children": [{"content": "0. c", "tag": "li", "lines": "5,6", "fold": 0, "children": []}, {"content": "1. d", "tag": "li", "lines": "6,7", "fold": 0, "children": []}]}]}"##;
        assert_eq!(
            outline_of("# R\n\n3. a\n4. b\n\n   0. c\n   1. d\n"),
            parse(expected)
        );
    }

    // data-lines に frontmatter の行数を足し、ルートの内容が空なら title で補う
    #[test]
    fn outline_lines_add_frontmatter_lines_and_title_fills_empty_root() {
        let expected = r##"{"content": "T", "tag": "ul", "lines": "3,5", "fold": 0, "children": [{"content": "a", "tag": "li", "lines": "3,4", "fold": 0, "children": []}, {"content": "b", "tag": "li", "lines": "4,5", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_with_frontmatter("---\ntitle: T\n---\n- a\n- b\n"),
            parse(expected)
        );
    }

    // checkbox は原文の [ ] / [x] を見る (エスケープと大文字は絵にならない)
    #[test]
    fn outline_checkbox_follows_source_not_rendered_text() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm0 2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1z\"/></svg> second", "tag": "h2", "lines": "2,3", "fold": 0, "children": []}, {"content": "[ ] escaped", "tag": "h2", "lines": "4,5", "fold": 0, "children": [{"content": "[ ] esc item", "tag": "li", "lines": "6,7", "fold": 0, "children": []}, {"content": "<svg width=\"16\" height=\"16\" viewBox=\"0 -3 24 24\"><path fill-rule=\"evenodd\" d=\"M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zm3.3 12.6 7.1-7.1-1.4-1.4-5.7 5.7-2.6-2.6-1.4 1.4z\"/></svg> done item", "tag": "li", "lines": "7,8", "fold": 0, "children": []}, {"content": "[X] upper", "tag": "li", "lines": "8,9", "fold": 0, "children": []}]}]}"##;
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

    // 見出しのない文書の 2 つのリストは空の容器のノードとして残る
    #[test]
    fn outline_multiple_lists_leave_empty_wrapper() {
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
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<pre data-lines=\"2,3\"><code>code\n</code></pre>", "tag": "pre", "lines": "2,3", "fold": 0, "children": []}]}"##;
        assert_eq!(
            outline_of("# R\n\n    code\n\n\n\n- after\n"),
            parse(expected)
        );
    }

    // CRLF の文書の行番号と表
    #[test]
    fn outline_crlf_lines_and_table() {
        let expected = r##"{"content": "R", "tag": "h1", "lines": "0,1", "fold": 0, "children": [{"content": "<table data-lines=\"5,8\">\n<thead data-lines=\"5,6\">\n<tr data-lines=\"5,6\">\n<th>x</th>\n</tr>\n</thead>\n<tbody data-lines=\"7,8\">\n<tr data-lines=\"7,8\">\n<td>y</td>\n</tr>\n</tbody>\n</table>", "tag": "table", "lines": "5,8", "fold": 0, "children": []}]}"##;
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
        let outline = build_outline(&arena, "# R\n\n- $x$\n", 0, None, false);
        assert_eq!(
            outline.features,
            ParsedFeatures {
                math: true,
                code: false
            }
        );
        let arena = Arena::new();
        let outline = build_outline(&arena, "# R\n\n```\nx\n```\n", 0, None, false);
        assert_eq!(
            outline.features,
            ParsedFeatures {
                math: false,
                code: true
            }
        );
        // 字下げのコードは色付けしないので、コードの印は立たない
        let arena = Arena::new();
        let outline = build_outline(&arena, "# R\n\n    x\n", 0, None, false);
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
        let expected = r##"{"content":"","tag":"ul","lines":"0,3","fold":0,"children":[{"content":"<code>a b</code>","tag":"li","lines":"0,2","fold":0,"children":[]},{"content":"c\u{FFFD}d","tag":"li","lines":"2,3","fold":0,"children":[]}]}"##;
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
