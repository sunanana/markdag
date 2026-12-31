// 原文: src/model/model.ts (2026-09-24)
// model 層の本体。frontmatter の markdag の下の指定 (relations、groups、tags と types、hooks と rules、tasks、legend、branches など) を、
// ノードの木に対して解決し、診断つきのグラフ (GraphModel) を組み立てる。
// 参照の解決 (Resolver) と式の形の検査 (check_shape) もここに置く。式の読み方 (区切りで分ける、参照を読む、解決する) と
// 参照の書き方 (escape_segment) は、原文の書き換えの層も同じものを使う (書き換えの側で写しを作らない)。frontmatter の位置の特定、スキーマの検査、
// タグの型の解決、フックの宣言の読み取りは別のモジュールが担い、ここはそれらを呼んで診断を集める。
// 参照の解決の失敗は例外でなく Result<_, SelectorError> で返し、呼び出し側が診断に直す (規則 2.5)。

use std::cell::OnceCell;
use std::collections::HashMap;
use std::fmt;
use std::sync::LazyLock;

use indexmap::{IndexMap, IndexSet};
use regex::Regex;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::layout::pipeline::{UnusedDirection, unused_directions_of_input};
use crate::model::hooks_decl::{resolve_hooks, rules_module};
use crate::model::icon_uses::{attach_group_icons, attach_tag_icons, unknown_body_marks};
use crate::model::icons::{IconIssue, resolve_icons};
use crate::model::locator::FrontmatterLocator;
use crate::model::nearest::Candidates;
use crate::model::reference_index::ReferenceIndex;
use crate::model::schema::schema_diagnostics;
use crate::model::tags::{TagLintOptions, TypeSource, lint_tags_with, resolve_tag_keys};
use crate::model::util::{JsValue, js_number_to_string, js_trim, unique_in_order};
use crate::parse::task::{DEFAULT_TASK_CYCLE, is_task_mark, task_state_of};
use crate::types::{
    Diagnostic, DimDisplayMode, Direction, DisplayMode, EditorModeSetting, EditorSettings,
    EditorStartMode, GraphModel, GroupDef, HookSpec, LayoutInput, LayoutInputEdge, LayoutInputNode,
    LayoutInputRelation, LegendItem, LegendPosition, ModelHooks, NodeTag, OutlineNode, PathStep,
    RelationKind, SegmentPosition, SegmentSettings, Severity, SourcePath, SourcePosition,
    TagDisplayMode, TagLintSeverity, TagLintUnknownKey, TaskDimOptions, TaskMark,
};

// ノードに添えるもの (詳細、タグ) の見せ方。規則 2.6: 原文の文字列の union の配列は enum の配列 (共有の型の enum の ALL が原文の順)
pub const DISPLAY_MODES: &[DisplayMode] = DisplayMode::ALL;
// タグの見せ方。出さない (never) を選べる点だけが詳細と違う
pub const TAG_DISPLAY_MODES: &[TagDisplayMode] = TagDisplayMode::ALL;
// 薄く表示するタスクのノードでの、詳細とタグの見せ方。keep = 文書の指定のまま
pub const DIM_DISPLAY_MODES: &[DimDisplayMode] = DimDisplayMode::ALL;
// 凡例に出す項目の既定 (この順で出す)
pub const DEFAULT_LEGEND: &[LegendItem] = LegendItem::ALL;
// 凡例を置く隅。先頭が既定
pub const LEGEND_POSITIONS: &[LegendPosition] = LegendPosition::ALL;

/// 原文: ModelOptions。buildModel に呼び出し側が渡すもの
// 規則 4 章: 共有の型の一覧にないので写し先のモジュールに置く。台帳 26 行と規則 2.1 の `x?: T` の行
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOptions {
    /// markdag.types.$ref で参照したファイルの中身。$ref に書いた文字列をキーに、YAML を読んだ値 (読めなければ Null)。
    /// キーがないか値が Undefined なら「渡していない」、Null は「読めなかった」(規則 2.3 の types / hookRefs の行)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub types: Option<IndexMap<String, JsValue>>,
    /// markdag.hooks.$ref で参照したモジュールの形。None は hookRefs そのものを渡していない (設計文書 (b) の HookSpec)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_refs: Option<HookSpec>,
    /// markdag.icons.$ref で参照したファイルの中身。types と同じく、$ref に書いた文字列をキーに YAML を読んだ値 (読めなければ Null)。
    /// キーがないか値が Undefined なら「渡していない」で、どちらも icons-unresolved になる
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icons: Option<IndexMap<String, JsValue>>,
}

// 規則 1 章 (A-021): 定数の正規表現は LazyLock と expect。
// 規則 2.4「.」は [^\n\r\u{2028}\u{2029}] (JS の . は改行に一致しない。台帳の parseSelector の行)
static BRANCH_WITH_EXPAND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\([^\n\r\u{2028}\u{2029}]*\)/\*\*?$").expect("固定の正規表現"));
// ASCII だけの固定の文字クラス (規則 2.4)
static REF_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\$[A-Za-z][A-Za-z0-9_-]*$").expect("固定の正規表現"));
// 区間の中の「\/」「\(」「\$」の「\」を落とす (台帳の区間のエスケープ外しの行。生の文字列の中の \ は 1 組だけ)
static SEGMENT_ESCAPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\([/($])").expect("固定の正規表現"));
static SPACES_AND_TABS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]+").expect("固定の正規表現"));
// relations の式の項の区切り (`-->`) と、項の中の区切り (`&`)。前後に空白かタブが要る
pub(crate) static ARROW: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]+-->[ \t]+").expect("固定の正規表現"));
pub(crate) static AMPERSAND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]+&[ \t]+").expect("固定の正規表現"));

/// 原文: normalize (model.ts:114)。NFC にし、空白とタブの並びを 1 つの空白にして前後を落とす。
/// 改行はまとめない点が本文の参照の文字 (解析の層の normalize_ref_text) と違う (規則 2.2 の名前が同じで中身が違う normalize の行)
fn normalize_frontmatter_text(text: &str) -> String {
    let nfc: String = text.nfc().collect();
    js_trim(&SPACES_AND_TABS.replace_all(&nfc, " ")).to_string()
}

/// 原文: splitPath。参照の経路を「/」で区切る。直前が「\」の「/」は区切りにしない
fn split_path(ref_text: &str) -> Vec<String> {
    // 規則 2.2「[...s] は chars().collect::<Vec<char>>()」
    let chars: Vec<char> = ref_text.chars().collect();
    let mut segments: Vec<String> = Vec::new();
    let mut current = String::new();
    for (index, &char) in chars.iter().enumerate() {
        // chars[index - 1] は先頭で undefined なので、先頭の「/」は区切りになる
        let previous = index.checked_sub(1).and_then(|i| chars.get(i));
        if char == '/' && previous != Some(&'\\') {
            segments.push(std::mem::take(&mut current));
        } else {
            current.push(char);
        }
    }
    segments.push(current);
    segments
}

// relations の式の中の区切り (`-->` と `&`) のうち、項の頭から数える区切り。前後の空白かタブも含めて探す
static OPERATOR_AT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]+(?:-->|&)[ \t]+").expect("固定の正規表現"));

/// relations の項と参照の区間を `"` で囲んだ書き方 (A-219) の、囲んだ部分のバイトの範囲 (両端の `"` を含む)。
/// 項か区間の頭 (式の頭、`-->` と `&` のあと、`/` と `(` のあと。前の空白は飛ばす) の `"` から、`\` でエスケープしていない次の `"` まで。
/// 頭でない `"` はふつうの字。閉じていなければ Err に開きの `"` の位置
fn quoted_spans(text: &str) -> Result<Vec<(usize, usize)>, usize> {
    let bytes = text.as_bytes();
    let mut spans = Vec::new();
    let mut at_start = true;
    let mut index = 0;
    while let Some(&byte) = bytes.get(index) {
        if at_start && byte == b'"' {
            let mut end = index + 1;
            loop {
                match bytes.get(end) {
                    None => return Err(index),
                    Some(b'\\') => end += 2,
                    Some(b'"') => break,
                    Some(_) => end += 1,
                }
            }
            spans.push((index, end + 1));
            index = end + 1;
            at_start = false;
            continue;
        }
        if matches!(byte, b' ' | b'\t') {
            // 空白とタブは ASCII なので、この位置は字の境界
            if let Some(found) = text.get(index..).and_then(|rest| OPERATOR_AT.find(rest)) {
                index += found.end();
                at_start = true;
            } else {
                index += 1;
            }
            continue;
        }
        at_start = matches!(byte, b'/' | b'(');
        index += 1;
    }
    Ok(spans)
}

// 囲んだ部分の中の字を区切りにならない字 (x) で埋めた写し。バイトの長さは同じなので、写しで探した区切りの位置を元の文字にそのまま使える
fn mask_quoted(text: &str, spans: &[(usize, usize)]) -> String {
    let mut bytes = text.as_bytes().to_vec();
    for &(start, end) in spans {
        for byte in bytes.iter_mut().take(end.saturating_sub(1)).skip(start + 1) {
            *byte = b'x';
        }
    }
    // 囲んだ部分は字ごと埋めるので、残るのは元の字の並び (UTF-8 として正しい)
    String::from_utf8(bytes).unwrap_or_else(|_| text.to_string())
}

/// relations の式を区切り (`-->` か `&`) で分ける。`"` で囲んだ名前の中の区切りは区切りにしない (A-219)。
/// 閉じていない `"` があれば Err に開きの位置
pub(crate) fn split_outside_quotes<'t>(
    text: &'t str,
    separator: &Regex,
) -> Result<Vec<&'t str>, usize> {
    let spans = quoted_spans(text)?;
    if spans.is_empty() {
        return Ok(separator.split(text).collect());
    }
    let masked = mask_quoted(text, &spans);
    let mut parts = Vec::new();
    let mut from = 0;
    for found in separator.find_iter(&masked) {
        parts.push(text.get(from..found.start()).unwrap_or_default());
        from = found.end();
    }
    parts.push(text.get(from..).unwrap_or_default());
    Ok(parts)
}

// `"` で囲んだ名前の中身。`\"` は `"`、`\\` は `\` にする
fn unquote(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\'
            && let Some(next @ ('"' | '\\')) = chars.clone().next()
        {
            out.push(next);
            chars.next();
        } else {
            out.push(c);
        }
    }
    out
}

/// 参照を「/」で区切った区間の、照合する名前。`"` で囲んだ区間は書いたままの名前 (「/」「$」「(」をエスケープとして読まない)、
/// 囲まない区間は今までどおり「\/」「\(」「\$」の「\」を落とす。閉じていない `"` があれば Err に開きの位置
fn path_segments(ref_text: &str) -> Result<Vec<String>, usize> {
    let spans = quoted_spans(ref_text)?;
    let unescaped =
        |segment: &str| normalize_frontmatter_text(&SEGMENT_ESCAPE.replace_all(segment, "$1"));
    if spans.is_empty() {
        return Ok(split_path(ref_text)
            .iter()
            .map(|segment| unescaped(segment))
            .collect());
    }
    let masked = mask_quoted(ref_text, &spans);
    let mut bounds: Vec<(usize, usize)> = Vec::new();
    let mut from = 0;
    let mut previous = None;
    for (index, c) in masked.char_indices() {
        if c == '/' && previous != Some('\\') {
            bounds.push((from, index));
            from = index + 1;
        }
        previous = Some(c);
    }
    bounds.push((from, ref_text.len()));
    Ok(bounds
        .into_iter()
        .map(|(start, end)| {
            let segment = ref_text.get(start..end).unwrap_or_default();
            let lead = segment.len() - segment.trim_start_matches([' ', '\t']).len();
            let tail = segment.trim_end_matches([' ', '\t']).len();
            let quoted = spans.contains(&(start + lead, start + tail));
            match segment.get(lead + 1..tail.saturating_sub(1)) {
                Some(inner) if quoted => normalize_frontmatter_text(&unquote(inner)),
                _ => unescaped(segment),
            }
        })
        .collect())
}

// 参照の区間 1 つが、ノードの名前に一致するか。名前のないノードはどの区間にも一致しない
fn matches_segment(name: &str, segment: &str, exact: bool) -> bool {
    !name.is_empty()
        && if exact {
            name == segment
        } else {
            name.starts_with(segment)
        }
}

// 閉じていない `"` の誤り
fn unclosed_quote(ref_text: &str) -> SelectorError {
    SelectorError::new(
        "relation-syntax",
        format!("「{ref_text}」の \" が閉じていません"),
        ref_text,
        Some("名前を \" で囲むときは閉じの \" も書きます。名前の中の \" は \\\" と書きます"),
    )
}

/// 参照の範囲 (原文: Selector['scope'])。境界にも文面にも出ない局所の union (規則 2.6、A-041)。
/// self は SelfScope (A-030)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SelectorScope {
    // そのノード自身
    SelfScope,
    // 配下の末端 (`X/*`)
    Leaves,
    // そのノードと配下のすべて (`X/**`)
    All,
    // 枝の枠 (`(X)`)。未対応なので X 自身として扱う
    Branch,
}

/// 原文: Selector
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Selector {
    pub(crate) ref_text: String,
    pub(crate) scope: SelectorScope,
}

/// relations の式の、`-->` で区切った項 1 つ (原文の名前のない型 `{ selectors: Selector[]; ids: number[] }`)
// 名前のない欄の型は「原文の変数名か欄名 + 意味」で名前を付ける (規則 4 章、A-100)
#[derive(Debug, Clone, PartialEq)]
struct RelationTerm {
    selectors: Vec<Selector>,
    ids: Vec<u32>,
}

/// 原文: SelectorError。参照の解決と式の読み取りの誤り。ref_text は原文の中でこの誤りが指す語、hint は直し方の手がかり
// 規則 2.5 (A-020): ref_text は String (原文の throw はすべて ref を渡す)
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SelectorError {
    code: String,
    message: String,
    ref_text: String,
    hint: Option<String>,
}

impl SelectorError {
    fn new(code: &str, message: String, ref_text: &str, hint: Option<&str>) -> SelectorError {
        SelectorError {
            code: code.to_string(),
            message,
            ref_text: ref_text.to_string(),
            hint: hint.map(str::to_string),
        }
    }
}

impl fmt::Display for SelectorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// 原文: Resolver。ノードの木に対して、relations と groups と branches の参照をノードの id に解決する
pub(crate) struct Resolver<'a> {
    // 規則 2.3 と台帳の Resolver.byId / children の行: IndexMap (byId の値は原文と同じくノードそのもの)
    by_id: IndexMap<u32, &'a OutlineNode>,
    children: IndexMap<u32, Vec<u32>>,
    index: ReferenceIndex<'a>,
    // 1 つに決まらなかった参照の字 → その理由。ノードの並びは変わらないので、同じ字ならいつも同じ理由になる。
    // 理由には名前の合うノードを全部調べて並べるので、同じ字がくり返されても 1 回で済ませる
    unresolved: HashMap<String, SelectorError>,
}

impl<'a> Resolver<'a> {
    /// 原文: Resolver の constructor
    pub(crate) fn new(nodes: &'a [OutlineNode]) -> Resolver<'a> {
        let mut by_id = IndexMap::new();
        let mut children: IndexMap<u32, Vec<u32>> = IndexMap::new();
        for node in nodes {
            by_id.insert(node.id, node);
            children.insert(node.id, Vec::new());
        }
        for node in nodes {
            // this.children.get(parent)?.push は親が無ければ黙って落とす
            if let Some(parent) = node.parent
                && let Some(list) = children.get_mut(&parent)
            {
                list.push(node.id);
            }
        }
        Resolver {
            by_id,
            children,
            index: ReferenceIndex::new(nodes),
            unresolved: HashMap::new(),
        }
    }

    /// 原文: childrenOf
    fn children_of(&self, id: u32) -> &[u32] {
        self.children.get(&id).map(Vec::as_slice).unwrap_or(&[])
    }

    /// 原文: descendants。先行順
    fn descendants(&self, id: u32) -> Vec<u32> {
        let mut result = Vec::new();
        for &child in self.children_of(id) {
            result.push(child);
            result.extend(self.descendants(child));
        }
        result
    }

    /// 原文: ancestors。ルート側が先
    fn ancestors(&self, id: u32) -> Vec<&'a OutlineNode> {
        let mut chain = Vec::new();
        let mut parent = self.by_id.get(&id).copied().and_then(|node| node.parent);
        while let Some(current) = parent {
            let node = self.by_id.get(&current).copied();
            if let Some(node) = node {
                chain.push(node);
            }
            parent = node.and_then(|node| node.parent);
        }
        // unshift の写し: 集めてから逆にする (台帳の ancestors の行)
        chain.reverse();
        chain
    }

    /// 原文: parseSelector
    pub(crate) fn parse_selector(&self, raw: &str) -> Result<Selector, SelectorError> {
        let mut text = js_trim(raw);
        // startsWith('(') && endsWith(')') と text.slice(1, -1)。strip の組は長さ 2 以上のときだけ通り、原文と同じ
        if let Some(inner) = text
            .strip_prefix('(')
            .and_then(|rest| rest.strip_suffix(')'))
        {
            return Ok(Selector {
                ref_text: js_trim(inner).to_string(),
                scope: SelectorScope::Branch,
            });
        }
        if BRANCH_WITH_EXPAND.is_match(text) {
            return Err(SelectorError::new(
                "relation-syntax",
                format!("括弧と /* は組み合わせられません: {raw}"),
                js_trim(raw),
                Some("枝の枠でまとめるか配下に展開するかの、どちらかにします"),
            ));
        }
        let mut scope = SelectorScope::SelfScope;
        if let Some(rest) = text.strip_suffix("/**") {
            text = rest;
            scope = SelectorScope::All;
        } else if let Some(rest) = text.strip_suffix("/*") {
            text = rest;
            scope = SelectorScope::Leaves;
        }
        if js_trim(text).is_empty() {
            return Err(SelectorError::new(
                "relation-syntax",
                format!("参照が空です: {raw}"),
                js_trim(raw),
                None,
            ));
        }
        Ok(Selector {
            ref_text: js_trim(text).to_string(),
            scope,
        })
    }

    /// 原文: resolveRef。完全一致だけで引く (A-217)。祖先のセグメントは、この順に並ぶ祖先がいるものだけを残す
    pub(crate) fn resolve_ref(&mut self, ref_text: &str) -> Result<u32, SelectorError> {
        let matched = self.resolve_path(ref_text)?;
        // resolve_path は指すノードを必ず最後に入れる
        Ok(matched.last().copied().unwrap_or_default())
    }

    /// 参照を resolve_ref と同じ規則で解決し、区間ごとに一致したノードの id を根の側から返す (最後が指すノード。
    /// $id の参照は指すノードだけ)。1 つに決まらなければ None。原文の書き換えの層が、名前を変えたノードに一致した区間を
    /// 見分けるのに使う
    pub(crate) fn find_path(&self, ref_text: &str) -> Option<Vec<u32>> {
        if let Some(ref_id) = ref_text
            .strip_prefix('$')
            .filter(|_| REF_ID.is_match(ref_text))
        {
            let mut found = self.index.with_ref_id(ref_id);
            let only = found.next()?;
            return found.next().is_none().then(|| vec![only.id]);
        }
        let segments = path_segments(ref_text).ok()?;
        let (last, ancestor_segments) = segments.split_last()?;
        let mut found = self.exact_matches(last, ancestor_segments);
        let (node, ancestors) = found.next()?;
        found.next().is_none().then(|| {
            ancestors
                .iter()
                .map(|ancestor| ancestor.id)
                .chain(std::iter::once(node.id))
                .collect()
        })
    }

    // 最後の区間と祖先の区間がすべて完全に一致するノードと、区間ごとに一致した祖先 (ノードの並びの順)。
    // 完全一致だけで引く (A-217。旧実装は完全一致がなければ前方一致で引き、ref-prefix の info で知らせた)
    fn exact_matches(
        &self,
        last: &str,
        ancestor_segments: &[String],
    ) -> impl Iterator<Item = (&'a OutlineNode, Vec<&'a OutlineNode>)> {
        self.index
            .named_under(last, ancestor_segments, true)
            .filter(|node| !node.ref_text.is_empty())
            .filter_map(|node| Some((node, self.ancestor_matches(node, ancestor_segments, true)?)))
    }

    // 祖先の区間を根の側から順に照合し、通れば区間ごとに一致した祖先を返す。strict はすべての区間を完全一致で照合する。
    // strict でなければ旧実装の規則 (その区間に完全に一致するノードがどこかにあれば完全一致、なければ前方一致) で、前方一致の候補を探すのに使う
    fn ancestor_matches(
        &self,
        node: &OutlineNode,
        segments: &[String],
        strict: bool,
    ) -> Option<Vec<&'a OutlineNode>> {
        if segments.is_empty() {
            return Some(Vec::new());
        }
        let mut chain = self.ancestors(node.id);
        let mut matched = Vec::new();
        for segment in segments {
            let exact = strict || self.index.has_name(segment);
            let index = chain
                .iter()
                .position(|ancestor| matches_segment(&ancestor.ref_text, segment, exact))?;
            matched.push(chain[index]);
            // chain.slice(index + 1)
            chain = chain.into_iter().skip(index + 1).collect();
        }
        Some(matched)
    }

    /// find_path と同じ。1 つに決まらなければ、その理由と直し方の手がかりを返す
    pub(crate) fn resolve_path(&mut self, ref_text: &str) -> Result<Vec<u32>, SelectorError> {
        if let Some(reason) = self.unresolved.get(ref_text) {
            return Err(reason.clone());
        }
        if let Some(path) = self.find_path(ref_text) {
            return Ok(path);
        }
        let reason = self.unresolved_reason(ref_text);
        self.unresolved.insert(ref_text.to_string(), reason.clone());
        Err(reason)
    }

    // find_path で 1 つに決まらない参照の、理由と直し方の手がかり
    fn unresolved_reason(&self, ref_text: &str) -> SelectorError {
        if let Some(ref_id) = ref_text
            .strip_prefix('$')
            .filter(|_| REF_ID.is_match(ref_text))
        {
            let missing = self.index.with_ref_id(ref_id).next().is_none();
            let hint = if missing {
                match self.index.closest_ref_id(ref_text) {
                    None => "本文のノードの行末に $id を書くと、その名前で指せます".to_string(),
                    Some(near) => format!("もしかして「{near}」"),
                }
            } else {
                "同じ $id を 2 つ以上のノードに書かないようにします".to_string()
            };
            return SelectorError::new(
                if missing {
                    "ref-not-found"
                } else {
                    "ref-ambiguous"
                },
                format!(
                    "{ref_text} が{}",
                    if missing {
                        "見つかりません"
                    } else {
                        "複数あります"
                    }
                ),
                ref_text,
                Some(&hint),
            );
        }
        let Ok(segments) = path_segments(ref_text) else {
            return unclosed_quote(ref_text);
        };
        // segments[segments.length - 1] ?? '' と segments.slice(0, -1) (split_path は 1 つ以上を返すので '' には届かない)
        let (last, ancestor_segments): (&str, &[String]) = match segments.split_last() {
            Some((last, rest)) => (last.as_str(), rest),
            None => ("", &[]),
        };
        let found: Vec<&'a OutlineNode> = self
            .exact_matches(last, ancestor_segments)
            .map(|(node, _)| node)
            .collect();
        if found.len() > 1 {
            let names: Vec<&str> = found.iter().map(|node| node.ref_text.as_str()).collect();
            return SelectorError::new(
                "ref-ambiguous",
                format!(
                    "「{ref_text}」に一致するノードが {} 個あります ({})",
                    js_number_to_string(found.len() as f64),
                    names.join("、")
                ),
                ref_text,
                Some(
                    "親のノードを付けて「親/子」と書くか、指したいノードの行末に $id を付けると 1 つに絞れます",
                ),
            );
        }
        // 前方一致の候補 (旧実装が前方一致で引いたノード) は引かずに、書き方の候補として示す。
        // 候補の数によらず ref-prefix (呼び出し側が warning にする) で、候補をすべて hint に並べる (A-218 (1))
        let suggestions = self.prefix_suggestions(last, ancestor_segments);
        if !suggestions.is_empty() {
            let named: Vec<String> = suggestions
                .iter()
                .map(|suggestion| format!("「{suggestion}」"))
                .collect();
            return SelectorError::new(
                "ref-prefix",
                format!("「{ref_text}」に完全に一致するノードがありません。前方一致では指しません"),
                ref_text,
                Some(&format!("もしかして{}", named.join("、"))),
            );
        }
        let hint = match nameless_hint(&self.index, last) {
            Some(hint) => hint,
            None => match self.index.closest_name(last) {
                None => REF_TEXT_HINT.to_string(),
                Some(near) => format!("もしかして「{near}」"),
            },
        };
        SelectorError::new(
            "ref-not-found",
            format!("「{ref_text}」に一致するノードがありません"),
            ref_text,
            Some(&hint),
        )
    }

    // 完全一致のない参照の、前方一致の候補を書き方 (「祖先/名前」) で返す。旧実装の順 (最後の区間が完全一致の候補を先に、
    // なければ前方一致の候補) で、最初に見つかった組だけ。祖先の区間は一致した祖先の名前に置き換える
    fn prefix_suggestions(&self, last: &str, ancestor_segments: &[String]) -> Vec<String> {
        // 空の区間はすべての名前の前方一致になるので候補にしない
        if last.is_empty() {
            return Vec::new();
        }
        for exact in [true, false] {
            let mut suggestions: IndexSet<String> = IndexSet::new();
            let candidates: Vec<&OutlineNode> = if exact {
                self.index
                    .named_under(last, ancestor_segments, false)
                    .collect()
            } else {
                self.index
                    .starting_with_under(last, ancestor_segments)
                    .collect()
            };
            for node in candidates {
                let Some(ancestors) = self.ancestor_matches(node, ancestor_segments, false) else {
                    continue;
                };
                let written: Vec<String> = ancestors
                    .iter()
                    .chain(std::iter::once(&node))
                    .enumerate()
                    .map(|(index, matched)| escape_segment(&matched.ref_text, index == 0))
                    .collect();
                suggestions.insert(written.join("/"));
            }
            if !suggestions.is_empty() {
                return suggestions.into_iter().collect();
            }
        }
        Vec::new()
    }

    /// 原文: expand。参照を解決し、範囲に応じてノードの id の並びに広げる
    fn expand(&mut self, selector: &Selector) -> Result<Vec<u32>, SelectorError> {
        let id = self.resolve_ref(&selector.ref_text)?;
        let ids = self.spread(id, selector.scope);
        if ids.is_empty() {
            return Err(SelectorError::new(
                "selector-empty",
                format!(
                    "「{}/*」は、配下にノードがないので展開できません",
                    selector.ref_text
                ),
                &selector.ref_text,
                Some("このノード自身を指すなら、末尾の /* を外します"),
            ));
        }
        Ok(ids)
    }

    /// 解決したノードを、範囲に応じて id の並びに広げる。配下の末端の範囲で、配下にノードがなければ空
    pub(crate) fn spread(&self, id: u32, scope: SelectorScope) -> Vec<u32> {
        match scope {
            SelectorScope::SelfScope | SelectorScope::Branch => vec![id],
            SelectorScope::All => {
                let mut ids = vec![id];
                ids.extend(self.descendants(id));
                ids
            }
            SelectorScope::Leaves => self
                .descendants(id)
                .into_iter()
                .filter(|&descendant| self.children_of(descendant).is_empty())
                .collect(),
        }
    }
}

/// 原文: checkShape。式の形が relations の種類の想定と違えば、その説明を返す
fn check_shape(kind: RelationKind, terms: &[RelationTerm]) -> Option<&'static str> {
    let (Some(first), Some(last)) = (terms.first(), terms.last()) else {
        return None;
    };
    if kind == RelationKind::Join
        && !(terms.len() == 2
            && last.ids.len() == 1
            && (first.ids.len() >= 2
                || first
                    .selectors
                    .iter()
                    .all(|s| s.scope == SelectorScope::Branch)))
    {
        return Some("join は「2 ノード以上 --> 1 ノード」の形を想定しています");
    }
    if kind == RelationKind::Fork
        && !(terms.len() == 2 && first.ids.len() == 1 && last.ids.len() >= 2)
    {
        return Some("fork は「1 ノード --> 2 ノード以上」の形を想定しています");
    }
    // ['self', 'branch'].includes(term.selectors[0]?.scope ?? '')
    if kind == RelationKind::Chain
        && !terms.iter().all(|term| {
            term.selectors.len() == 1
                && matches!(
                    term.selectors.first().map(|s| s.scope),
                    Some(SelectorScope::SelfScope | SelectorScope::Branch)
                )
        })
    {
        return Some("chain は、すべての項が 1 ノードの形を想定しています");
    }
    None
}

/// 原文: formatDiagnostics (src/render.ts:61-68)。
/// 診断を 1 件 1 行 (`severity code line:column message`) の文字にし、hint があれば次の行に 4 つの空白で下げて添える。
/// 位置のないものは `line:column ` を省く。CLI の check が出す形 (docs/validation.md の「Reading the output」)
// 写し先は Diagnostic の組み立てと同じ model.rs に置く (manifest に render.ts の行がないため。A-213)
pub fn format_diagnostics(diagnostics: &[Diagnostic]) -> String {
    diagnostics
        .iter()
        .map(|item| {
            let place = item
                .at
                .as_ref()
                .map_or_else(String::new, |at| format!("{}:{} ", at.line, at.column));
            // 規則 2.1 の真偽: 原文の `item.hint ?` は空文字も偽
            let hint = match item.hint.as_deref() {
                Some(hint) if !hint.is_empty() => format!("\n    {hint}"),
                _ => String::new(),
            };
            format!(
                "{} {} {place}{}{hint}",
                item.severity.as_str(),
                item.code,
                item.message
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

// 書いた direction が配置で使われないキーの warning。
// 判定は配置と同じ関数で、折りたたみのない形で行う。direction を書いたグループがなければ何もしない
// (図全体の direction が使われないのも、ルートを含むグループに direction を書いたときだけ)
#[allow(clippy::too_many_arguments)]
fn report_unused_directions(
    diagnostics: &mut Vec<Diagnostic>,
    locator: &FrontmatterLocator,
    nodes: &[OutlineNode],
    relations: &[LayoutInputRelation],
    suppress_root_line: &[u32],
    groups: &[GroupDef],
    groups_of: &IndexMap<u32, Vec<String>>,
    direction: Option<Direction>,
) {
    if nodes.is_empty() || !groups.iter().any(|group| group.direction.is_some()) {
        return;
    }
    let input = LayoutInput {
        name: String::new(),
        nodes: nodes
            .iter()
            .map(|node| LayoutInputNode {
                id: node.id,
                label: node.ref_text.clone(),
                width: 0.0,
                height: 0.0,
                groups: node.groups.clone(),
            })
            .collect(),
        tree_edges: nodes
            .iter()
            .filter_map(|node| {
                node.parent.map(|parent| LayoutInputEdge {
                    source: parent,
                    target: node.id,
                })
            })
            .collect(),
        relations: relations.to_vec(),
        suppress_root_line: suppress_root_line.to_vec(),
        folded: Vec::new(),
    };
    // 射影の誤りは配置の段が知らせるので、ここでは判定しないだけにする
    let Ok(found) = unused_directions_of_input(&input, groups, groups_of, direction) else {
        return;
    };
    for entry in &found.unused {
        let path: SourcePath = match &entry.group {
            Some(id) => vec![key("markdag"), key("groups"), key(id), key("direction")],
            None => vec![key("markdag"), key("direction")],
        };
        let id = entry.group.as_deref().unwrap_or_default();
        // ほかのまとまりで効いている向きは、行を消すと並びが変わる。一部で使われないことだけを知らせ、消す案内はしない
        let partial = found.effective.contains(id);
        let (message, hint) = match &entry.reason {
            UnusedDirection::Loose if partial => (
                format!(
                    "グループ「{id}」の direction は、一部のまとまりでは使われません。ほかのグループとメンバーの一部だけが重なるまとまりは、1 つのかたまりに並べられず、メンバーは外の向きで並びます"
                ),
                format!(
                    "ほかのまとまりは「{id}」の direction で並んでいます。重なるグループとメンバーを入れ子か別々にすると、どのまとまりもこの向きで並びます。chain でつないだ見出しは 1 つのまとまりになり、重なりが広がることがあります"
                ),
            ),
            UnusedDirection::HiddenByInner { inner } if partial => (
                format!(
                    "グループ「{id}」の direction は、一部のまとまりでは使われません。グループ「{inner}」と同じメンバーを囲むまとまりは、内側の「{inner}」の向きで並びます"
                ),
                format!(
                    "そのまとまりの並びの向きは「{inner}」の direction で決まります。ほかのまとまりは「{id}」の direction で並んでいます"
                ),
            ),
            UnusedDirection::Loose => (
                format!(
                    "グループ「{id}」はほかのグループとメンバーの一部だけが重なるので、1 つのかたまりに並べられず、direction は使われません。メンバーは外の向きで並びます"
                ),
                "重なるグループとメンバーを入れ子か別々にすると、この向きで並びます。chain でつないだ見出しは 1 つのまとまりになり、重なりが広がることがあります。使わないなら direction の行を消します".to_string(),
            ),
            UnusedDirection::HiddenByInner { inner } => (
                format!(
                    "グループ「{id}」はグループ「{inner}」と同じメンバーを囲み、内側の「{inner}」の向きで並ぶので、direction は使われません"
                ),
                format!(
                    "並びの向きは「{inner}」の direction で決まります。使わないなら direction の行を消します"
                ),
            ),
            UnusedDirection::DiagramHiddenBy { group, direction } => (
                format!(
                    "図全体の direction は使われません。グループ「{group}」がルートを含んですべてのノードを囲み、その向き ({}) で並びます",
                    direction.as_str()
                ),
                format!(
                    "図全体の向きで並べるには、グループ「{group}」の direction を消すか、図全体と同じ向きにします"
                ),
            ),
        };
        report(
            diagnostics,
            Severity::Warning,
            "direction-unused",
            message,
            locator.key(&path),
            Some(hint),
        );
    }
}

// markdag.icons の表と、タグとグループへの対応づけで見つかった問題を、frontmatter の位置に直して積む。
// at_key が真ならキーの位置、偽なら値の位置を指す
fn report_icon_issues(
    diagnostics: &mut Vec<Diagnostic>,
    locator: &FrontmatterLocator,
    issues: impl IntoIterator<Item = IconIssue>,
) {
    for issue in issues {
        let at = if issue.at_key {
            locator.key(&issue.path)
        } else {
            locator.value(&issue.path, None)
        };
        report(
            diagnostics,
            issue.severity,
            &issue.code,
            issue.message,
            at,
            issue.hint,
        );
    }
}

/// 原文: buildModel の report。診断を 1 件積む (at と hint は無ければ null)
// 規則 2.6 (A-040) と台帳 52 行: diagnostics を捕まえる閉包は、&mut Vec<Diagnostic> を引数にした自由な関数にする
fn report(
    diagnostics: &mut Vec<Diagnostic>,
    severity: Severity,
    code: &str,
    message: String,
    at: Option<SourcePosition>,
    hint: Option<String>,
) {
    diagnostics.push(Diagnostic {
        severity,
        code: code.to_string(),
        message,
        at,
        hint,
    });
}

// 参照が見つからないときの既定の hint。スキーマの x-hint (members と branches の項目) と同じ文
const REF_TEXT_HINT: &str = "ノードの 1 行目の文字をそのまま書きます (装飾とタグは除いた文字)";

// 前方一致の候補の書き方: 名前の中の「/」は「\/」に、先頭の区間が「$」か「(」で始まるなら「\」を前に付ける (区間のエスケープの逆)。
// 区切りとして読まれる「 --> 」「 & 」を含む名前と「"」で始まる名前は「"」で囲む (中の「"」と「\」はエスケープする。A-219)
pub(crate) fn escape_segment(name: &str, first: bool) -> String {
    if ARROW.is_match(name) || AMPERSAND.is_match(name) || name.starts_with('"') {
        return format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""));
    }
    let escaped = name.replace('/', "\\/");
    if first && (escaped.starts_with('$') || escaped.starts_with('(')) {
        format!("\\{escaped}")
    } else {
        escaped
    }
}

// 名前を持たないノード (1 行目が空の項目と、見出しの直下の表とコード。A-219) の中身の文字で指そうとした参照への hint。
// 内容の最初の行の文字が参照の最後の区間で始まるノードがあれば案内する
fn nameless_hint(index: &ReferenceIndex<'_>, last: &str) -> Option<String> {
    (!last.is_empty() && index.has_nameless_starting(last)).then(|| {
        format!(
            "「{last}」は名前を持たないノードの中の文字です。名前はノードの 1 行目の文字なので、1 行目が空の項目 (と見出しの直下の表やコード) は文字では指せません。1 行目にラベルを書くか (表やコードはラベルの項目の 2 行目以降に書きます)、1 行目の行末に $id を付けて $id で指します"
        )
    })
}

// 道すじのキーの 1 段を作る何度も出る同じ式を private の関数 1 つにまとめる (規則 2.6、A-072)
fn key(name: &str) -> PathStep {
    PathStep::Key(name.to_string())
}

/// 原文: buildModel。
/// ノードの木と frontmatter から、relations と groups と tags を解決したグラフと、その診断を組み立てる。
/// markdown (原文) を渡すと、診断に frontmatter での位置が付く
pub fn build_model(
    nodes: &[OutlineNode],
    frontmatter: &JsValue,
    markdown: Option<&str>,
    extra: &ModelOptions,
) -> GraphModel {
    build_model_with_own_groups(nodes, frontmatter, markdown, extra).0
}

/// グラフと、ノードごとの直接決まる所属 (本文の %名前 と members の指定。祖先から受け継いだ分は入らない)
pub(crate) fn build_model_with_own_groups(
    nodes: &[OutlineNode],
    frontmatter: &JsValue,
    markdown: Option<&str>,
    extra: &ModelOptions,
) -> (GraphModel, IndexMap<u32, IndexSet<String>>) {
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut resolver = Resolver::new(nodes);
    let locator = FrontmatterLocator::new(markdown);
    // YAML として読めない frontmatter は、値の読み取り (解析の層) が丸ごと捨てるので、指定が何も効かない。
    // 位置付きの解析はその誤りを見ているので、ここで知らせる
    for error in locator.syntax_errors() {
        diagnostics.push(Diagnostic {
            severity: Severity::Error,
            code: "yaml-syntax".to_string(),
            message: format!("frontmatter を YAML として読めません: {}", error.message),
            at: error.at,
            hint: Some(
                "この frontmatter は丸ごと無視されるので、markdag の指定は何も効きません"
                    .to_string(),
            ),
        });
    }
    // frontmatter の形と型はスキーマ 1 枚が出どころ。ここから下では、木やグラフを見ないと決まらない検査だけを行う
    diagnostics.extend(schema_diagnostics(frontmatter, &locator));

    // 閉路の検査に使うグラフ。ツリーのエッジを入れておき、relations を記述順に足していく
    // existing はすでにある線の (始点, 終点)
    let mut graph = crate::model::cycle_check::CycleCheck::new(nodes.iter().map(|node| node.id));
    let mut existing: IndexSet<(u32, u32)> = IndexSet::new();
    for node in nodes {
        let Some(parent) = node.parent else { continue };
        graph.add_edge(parent, node.id);
        existing.insert((parent, node.id));
    }
    let name = |id: u32| -> String {
        // 規則 2.1 の `||`: refText が空文字なら #id。nodes[id - 1] の範囲外 (undefined) も #id
        (id as usize)
            .checked_sub(1)
            .and_then(|index| nodes.get(index))
            .map(|node| node.ref_text.as_str())
            .filter(|text| !text.is_empty())
            .map_or_else(
                || format!("#{}", js_number_to_string(f64::from(id))),
                str::to_string,
            )
    };

    // markdag の指定はすべて markdag キーの下にある。知らないキー、使えない値、markdag の外に置かれた指定は、どれもスキーマが警告にしている
    let empty: IndexMap<String, JsValue> = IndexMap::new();
    let options = match frontmatter {
        JsValue::Object(entries) => match entries.get("markdag") {
            Some(JsValue::Object(markdag)) => markdag,
            _ => &empty,
        },
        _ => &empty,
    };

    let mut relations: Vec<LayoutInputRelation> = Vec::new();
    let mut warned_branch = false;
    // 写像でない relations、文字列でない式、--> のない式は、どれもスキーマが警告にしている
    let relations_raw = match options.get("relations") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    // 規則 2.3 (決定 8): 書かれた順に回す
    for (kind_key, value) in relations_raw {
        // 規則 2.6 (A-022): 原文の KINDS.includes(key as RelationKind) は from_js (KINDS は RelationKind::ALL と同じ並び)
        let Some(kind) = RelationKind::from_js(&JsValue::String(kind_key.clone())) else {
            continue;
        };
        let list: &[JsValue] = match value {
            JsValue::Array(items) => items,
            other => std::slice::from_ref(other),
        };
        // 添字は元の配列の添字 (filter していない。台帳 49 行)
        for (index, expression) in list.iter().enumerate() {
            let JsValue::String(expression) = expression else {
                continue;
            };
            // `"` で囲んだ名前の中の `-->` と `&` は区切りにしない (A-219)。閉じていない `"` は、式として読める行だけ誤りにする
            let split = split_outside_quotes(expression, &ARROW);
            let parts: Vec<&str> = match &split {
                Ok(parts) => parts.clone(),
                Err(_) => ARROW.split(expression).collect(),
            };
            if parts.len() < 2 {
                continue;
            }
            // 一覧で書かれたときは添字まで、1 つだけ書かれたときはキーまでが、この式の道すじ
            let path: SourcePath = if matches!(value, JsValue::Array(_)) {
                vec![
                    key("markdag"),
                    key("relations"),
                    key(kind_key),
                    PathStep::Index(index),
                ]
            } else {
                vec![key("markdag"), key("relations"), key(kind_key)]
            };
            let place =
                |inner: Option<&str>| -> Option<SourcePosition> { locator.value(&path, inner) };
            // 規則 2.5: try の本体は Result を返す閉包。catch は Err の腕、finally は match のあと
            let outcome = (|| -> Result<(), SelectorError> {
                // 規則 2.3 (A-007): 項ごとに、その項の selectors をすべて読んでから、その項を展開する
                if split.is_err() {
                    return Err(unclosed_quote(js_trim(expression)));
                }
                let mut terms: Vec<RelationTerm> = Vec::new();
                for part in &parts {
                    let selectors = split_outside_quotes(part, &AMPERSAND)
                        .map_err(|_| unclosed_quote(js_trim(part)))?
                        .into_iter()
                        .map(|raw| resolver.parse_selector(raw))
                        .collect::<Result<Vec<Selector>, SelectorError>>()?;
                    let mut expanded: Vec<u32> = Vec::new();
                    for selector in &selectors {
                        expanded.extend(resolver.expand(selector)?);
                    }
                    terms.push(RelationTerm {
                        selectors,
                        ids: unique_in_order(expanded),
                    });
                }
                if !warned_branch
                    && terms.iter().any(|term| {
                        term.selectors
                            .iter()
                            .any(|selector| selector.scope == SelectorScope::Branch)
                    })
                {
                    warned_branch = true;
                    report(
                        &mut diagnostics,
                        Severity::Warning,
                        "not-supported",
                        "(X) の枝の枠は未対応です。X 自身から線を出します".to_string(),
                        place(None),
                        None,
                    );
                }
                if let Some(shape) = check_shape(kind, &terms) {
                    report(
                        &mut diagnostics,
                        Severity::Warning,
                        "shape-mismatch",
                        format!("「{expression}」: {shape}"),
                        place(None),
                        None,
                    );
                }

                // 原文の terms.slice(1).forEach((term, index) => terms[index]) は、隣り合う 2 項の組
                for (previous, term) in terms.iter().zip(terms.iter().skip(1)) {
                    for &source in &previous.ids {
                        for &target in &term.ids {
                            let label = format!("{} --> {}", name(source), name(target));
                            if source == target {
                                report(
                                    &mut diagnostics,
                                    Severity::Error,
                                    "self-loop",
                                    format!("始点と終点が同じです: {label}"),
                                    place(Some(&name(source))),
                                    None,
                                );
                            } else if existing.contains(&(source, target)) {
                                report(
                                    &mut diagnostics,
                                    Severity::Warning,
                                    "duplicate-edge",
                                    format!("同じ線がすでにあります: {label}"),
                                    place(Some(&name(target))),
                                    Some(
                                        "この向きの線はすでにあります。重なった指定を消せます"
                                            .to_string(),
                                    ),
                                );
                            } else if graph.reaches(target, source) {
                                report(
                                    &mut diagnostics,
                                    Severity::Error,
                                    "cycle",
                                    format!("閉路になるので追加しません: {label}"),
                                    place(Some(&name(target))),
                                    Some(format!(
                                        "「{}」から「{}」へ、すでに道があります。向きを入れ替えるか、この指定を消します",
                                        name(target),
                                        name(source)
                                    )),
                                );
                            } else {
                                existing.insert((source, target));
                                graph.add_edge(source, target);
                                relations.push(LayoutInputRelation {
                                    source,
                                    target,
                                    kind,
                                    origin: expression.clone(),
                                });
                            }
                        }
                    }
                }
                Ok(())
            })();
            if let Err(error) = outcome {
                // 規則 2.1: place(error.ref) の ref が空文字なら偽 (台帳 43 行)。原文と同じく判定は位置の特定の側 (value) が持つ
                let at = place(Some(error.ref_text.as_str()));
                // 前方一致の候補しかない参照 (A-217) は、線を引かずに warning で知らせる
                let severity = if error.code == "ref-prefix" {
                    Severity::Warning
                } else {
                    Severity::Error
                };
                report(
                    &mut diagnostics,
                    severity,
                    &error.code,
                    format!("「{expression}」: {}", error.message),
                    at,
                    error.hint,
                );
            }
        }
    }

    let top_level: IndexSet<u32> = nodes
        .iter()
        .filter(|node| node.depth == 2)
        .map(|node| node.id)
        .collect();
    let mut suppress_root_line: Vec<u32> =
        unique_in_order(relations.iter().map(|relation| relation.target))
            .into_iter()
            .filter(|id| top_level.contains(id))
            .collect();
    // 規則 2.3: `(a, b) => a - b` は u32 の昇順 (sort は安定)
    suppress_root_line.sort();

    // groups: 本文の %名前、members の指定、祖先からの継承の 3 つを合わせる
    let mut groups: Vec<GroupDef> = Vec::new();
    let mut direct: IndexMap<u32, IndexSet<String>> = nodes
        .iter()
        .map(|node| (node.id, node.groups.iter().cloned().collect()))
        .collect();
    let groups_raw = match options.get("groups") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    // 規則 2.3 (決定 8、台帳 46 行): 書かれた順に回す (整数に見えるキーを先頭へ並べない。差は審判の決定済みの差の一覧)
    for (id, raw) in groups_raw {
        let def = match raw {
            JsValue::Object(entries) => entries,
            _ => &empty,
        };
        groups.push(GroupDef {
            id: id.clone(),
            label: match def.get("label") {
                Some(JsValue::String(label)) => label.clone(),
                _ => id.clone(),
            },
            color: match def.get("color") {
                Some(JsValue::String(color)) => Some(color.clone()),
                _ => None,
            },
            boundary: matches!(def.get("boundary"), Some(JsValue::Bool(true))),
            defined: true,
            // ロゴは markdag.icons の表を読んだあとで入れる
            icon: None,
            direction: def.get("direction").and_then(Direction::from_js),
        });
        let members: &[JsValue] = match def.get("members") {
            Some(JsValue::Array(items)) => items,
            _ => &[],
        };
        for (index, member) in members.iter().enumerate() {
            // 文字列でない要素と空の要素はスキーマが警告にしているので、同じ誤りを二重に出さない
            let JsValue::String(member) = member else {
                continue;
            };
            if js_trim(member).is_empty() {
                continue;
            }
            let member_path: SourcePath = vec![
                key("markdag"),
                key("groups"),
                key(id),
                key("members"),
                PathStep::Index(index),
            ];
            let member_place = |inner: Option<&str>| -> Option<SourcePosition> {
                locator.value(&member_path, inner)
            };
            let outcome = (|| -> Result<(), SelectorError> {
                let selector = resolver.parse_selector(member)?;
                if selector.scope == SelectorScope::Branch {
                    return Err(SelectorError::new(
                        "group-invalid",
                        "members に (X) は書けません".to_string(),
                        member,
                        Some("括弧を外して書きます"),
                    ));
                }
                for node_id in resolver.expand(&selector)? {
                    if let Some(set) = direct.get_mut(&node_id) {
                        set.insert(id.clone());
                    }
                }
                Ok(())
            })();
            if let Err(error) = outcome {
                let at = member_place(Some(error.ref_text.as_str()));
                report(
                    &mut diagnostics,
                    Severity::Warning,
                    &error.code,
                    format!("markdag.groups.{id}.members「{member}」: {}", error.message),
                    at,
                    error.hint,
                );
            }
        }
    }
    // groups に入れた名前。あるかを引くだけで、並びは groups が持つ
    let mut known: IndexSet<&str> = groups_raw.keys().map(String::as_str).collect();
    for node in nodes {
        for group_name in &node.groups {
            if known.insert(group_name) {
                groups.push(GroupDef {
                    id: group_name.clone(),
                    label: group_name.clone(),
                    color: None,
                    boundary: false,
                    defined: false,
                    icon: None,
                    direction: None,
                });
            }
        }
    }
    let order: IndexMap<String, usize> = groups
        .iter()
        .enumerate()
        .map(|(index, group)| (group.id.clone(), index))
        .collect();
    let mut groups_of: IndexMap<u32, Vec<String>> = IndexMap::new();
    for node in nodes {
        let inherited: Vec<String> = match node.parent {
            None => Vec::new(),
            Some(parent) => groups_of.get(&parent).cloned().unwrap_or_default(),
        };
        let all: IndexSet<String> = inherited
            .into_iter()
            .chain(direct.get(&node.id).into_iter().flatten().cloned())
            .collect();
        let mut sorted: Vec<String> = all.into_iter().collect();
        // 規則 2.3: 安定な sort_by。order にない名前は 0 (`?? 0`)
        sorted.sort_by(|a, b| {
            order
                .get(a)
                .copied()
                .unwrap_or(0)
                .cmp(&order.get(b).copied().unwrap_or(0))
        });
        groups_of.insert(node.id, sorted);
    }
    // 図全体の並べ方の向き。LR / TB でなければ None (値の誤りはスキーマが知らせる)
    let direction = options.get("direction").and_then(Direction::from_js);
    report_unused_directions(
        &mut diagnostics,
        &locator,
        nodes,
        &relations,
        &suppress_root_line,
        &groups,
        &groups_of,
        direction,
    );

    // tags: 定義なしで使え、配下には継承しない。見せ方は文書がまとめて決める (キーごとの指定はない)
    let tag_options_raw = match options.get("tags") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    // 規則 2.6 (A-022): TAG_DISPLAY_MODES.includes(v) は from_js
    let tag_display = tag_options_raw
        .get("display")
        .and_then(TagDisplayMode::from_js)
        .unwrap_or(TagDisplayMode::Always);
    let tag_direction = tag_options_raw
        .get("direction")
        .and_then(Direction::from_js);
    let mut tags_of: IndexMap<u32, Vec<NodeTag>> = IndexMap::new();
    for node in nodes {
        tags_of.insert(node.id, node.tags.clone());
    }

    // types と tags.keys: 型をキーごとの定義に解決し、本文のタグを検査する。$ref のファイルは呼び出し側が読んで extra.types に渡す
    let types_raw = match options.get("types") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    let refs_listed = matches!(types_raw.get("$ref"), Some(JsValue::Array(_)));
    // (配列での元の添字, ref)。文字列でない項目は飛ばすが、診断の道すじには元の添字を使う
    // (旧実装は飛ばしたあとの添字を使い、`$ref: [1, './a.yaml']` で types-unresolved が `$ref[0]` を指した。docs/ignore/bugs/TODO.md の e)
    let refs: Vec<(usize, &String)> = match types_raw.get("$ref") {
        Some(JsValue::String(one)) => vec![(0, one)],
        Some(JsValue::Array(items)) => items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| match item {
                JsValue::String(text) => Some((index, text)),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    let mut sources: Vec<TypeSource> = Vec::new();
    let mut unresolved = false;
    for &(index, ref_text) in &refs {
        // 規則 2.3 (A-011): キーがない、または値が Undefined は「渡していない」、Null は「読めなかった」。
        // 規則 2.1 の `obj[k]`: 自分の持つキーだけを見る (`toString` や `__proto__` で prototype の値を引かない。決定済みの差)
        let loaded = extra
            .types
            .as_ref()
            .and_then(|types| types.get(ref_text.as_str()))
            .filter(|value| !matches!(value, JsValue::Undefined));
        if let Some(JsValue::Object(defs)) = loaded {
            sources.push(TypeSource {
                label: (*ref_text).clone(),
                defs: defs.clone(),
                path: None,
            });
            continue;
        }
        unresolved = true;
        let path: SourcePath = if refs_listed {
            vec![
                key("markdag"),
                key("types"),
                key("$ref"),
                PathStep::Index(index),
            ]
        } else {
            vec![key("markdag"), key("types"), key("$ref")]
        };
        report(
            &mut diagnostics,
            Severity::Warning,
            "types-unresolved",
            format!(
                "markdag.types.$ref「{ref_text}」を読めなかったので、その中の型は使えません (その型を使うキーは検査しません)"
            ),
            locator.value(&path, None),
            Some(if loaded.is_none() {
                "呼び出し側が読んで buildModel の types に渡します (npm run check は文書の場所からの相対で読みます)".to_string()
            } else {
                "ファイルが YAML のキーと値の組として読めるか確かめます".to_string()
            }),
        );
    }
    // 規則 2.3 (台帳 51 行): $ref を除くのは shift_remove (順を保つ)
    let mut own_types = types_raw.clone();
    own_types.shift_remove("$ref");
    sources.push(TypeSource {
        label: "markdag.types".to_string(),
        defs: own_types,
        path: Some(vec![key("markdag"), key("types")]),
    });
    let raw_keys = match tag_options_raw.get("keys") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    let mut resolved = resolve_tag_keys(
        &sources,
        raw_keys,
        &[key("markdag"), key("tags"), key("keys")],
        unresolved,
    );
    let lint = TagLintOptions {
        severity: match tag_options_raw.get("lint") {
            Some(JsValue::String(value)) if value == "error" => TagLintSeverity::Error,
            _ => TagLintSeverity::Warning,
        },
        unknown_key: match tag_options_raw.get("unknownKey") {
            Some(JsValue::String(value)) if value == "deny" => TagLintUnknownKey::Deny,
            _ => TagLintUnknownKey::Allow,
        },
    };
    // 規則 2.3: 原文の [...resolved.issues, ...lintTags(...)] は、lintTags を済ませてから並べる
    let linted = lint_tags_with(nodes, &resolved.keys, &lint, Some(&resolver.index));
    for issue in resolved.issues.iter().chain(linted.iter()) {
        // 規則 2.1: issue.path は配列なので空でも真 (is_some だけ)
        let at = issue.at.clone().or_else(|| {
            issue
                .path
                .as_ref()
                .and_then(|path| locator.value(path, None))
        });
        diagnostics.push(Diagnostic {
            severity: issue.severity,
            code: issue.code.clone(),
            message: issue.message.clone(),
            at,
            hint: issue.hint.clone(),
        });
    }

    // hooks: 文書は使うフックの名前だけを宣言し、実体は呼び出し側が渡す。ここでは宣言と実体を突き合わせて診断を出す
    let hooks = resolve_hooks(
        options.get("hooks").unwrap_or(&JsValue::Undefined),
        extra.hook_refs.as_ref(),
    );
    for issue in &hooks.issues {
        let at = issue
            .path
            .as_ref()
            .and_then(|path| locator.value(path, None));
        report(
            &mut diagnostics,
            issue.severity,
            &issue.code,
            issue.message.clone(),
            at,
            issue.hint.clone(),
        );
    }
    // rules: コードを書かずに使える規則。組み込みのフックにして、宣言したフックより先に評価する (並べるのは JS の包み)
    let rules = rules_module(options.get("rules").unwrap_or(&JsValue::Undefined));
    let group_ids: IndexSet<&str> = groups.iter().map(|group| group.id.as_str()).collect();
    let near_groups = OnceCell::new();
    // rulesModule が文字列だけを残した一覧に、配列での元の添字を添える。診断の道すじには元の添字を使う
    // (旧実装は飛ばしたあとの添字を使い、`readonlyGroups: [1, 'x']` で「x」の option-invalid が `readonlyGroups[0]` を指した。
    // docs/ignore/bugs/TODO.md の f)
    let readonly_indices: Vec<usize> = match options
        .get("rules")
        .and_then(|rules| match rules {
            JsValue::Object(entries) => entries.get("taskToggle"),
            _ => None,
        })
        .and_then(|toggle| match toggle {
            JsValue::Object(entries) => entries.get("readonlyGroups"),
            _ => None,
        }) {
        Some(JsValue::Array(items)) => items
            .iter()
            .enumerate()
            .filter(|(_, item)| matches!(item, JsValue::String(_)))
            .map(|(index, _)| index)
            .collect(),
        _ => Vec::new(),
    };
    for (&index, group_name) in readonly_indices
        .iter()
        .zip(rules.iter().flat_map(|rules| rules.readonly_groups.iter()))
    {
        if group_ids.contains(group_name.as_str()) {
            continue;
        }
        let near_groups = near_groups.get_or_init(|| group_ids.iter().collect::<Candidates>());
        let hint = match near_groups.closest(group_name) {
            None => "本文で %名前 を付けるか、markdag.groups に定義します".to_string(),
            Some(near) => format!("もしかして「{near}」"),
        };
        report(
            &mut diagnostics,
            Severity::Warning,
            "option-invalid",
            format!(
                "markdag.rules.taskToggle.readonlyGroups: グループ「{group_name}」は、この文書のどのノードにも付いていません"
            ),
            locator.value(
                &[
                    key("markdag"),
                    key("rules"),
                    key("taskToggle"),
                    key("readonlyGroups"),
                    PathStep::Index(index),
                ],
                None,
            ),
            Some(hint),
        );
    }

    let details_options = match options.get("details") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    // 規則 2.6 (A-022): DISPLAY_MODES.includes(v) は from_js
    let details_mode = details_options
        .get("display")
        .and_then(DisplayMode::from_js);
    // tasks: クリックで進む順と、薄く表示する状態。使えない値は指定なしとして扱う (診断はスキーマの検証が出す)。
    // 順は 2 つ以上でないと進めないので、それだけはここで知らせる
    let task_options = match options.get("tasks") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    let cycle_raw: Option<&[JsValue]> = match task_options.get("cycle") {
        Some(JsValue::Array(items)) => Some(items),
        _ => None,
    };
    let cycle_marks: Vec<TaskMark> = unique_in_order(
        cycle_raw
            .unwrap_or_default()
            .iter()
            .filter_map(is_task_mark),
    );
    if cycle_raw.is_some_and(|items| items.len() < 2) {
        report(
            &mut diagnostics,
            Severity::Warning,
            "option-invalid",
            "markdag.tasks.cycle: クリックで進む順は、記号を 2 つ以上並べます".to_string(),
            locator.value(&[key("markdag"), key("tasks"), key("cycle")], None),
            Some("未完了と完了の行き来なら書かずに済みます。作業中を挟むなら [' ', '/', 'x'] と書きます".to_string()),
        );
    }
    let task_cycle: Vec<TaskMark> = if cycle_marks.len() >= 2 {
        cycle_marks
    } else {
        DEFAULT_TASK_CYCLE.to_vec()
    };
    // 配列なら { states: 配列 }、写像ならそのまま、それ以外は {}
    let dim_raw: IndexMap<String, JsValue> = match task_options.get("dim") {
        Some(states @ JsValue::Array(_)) => {
            IndexMap::from([("states".to_string(), states.clone())])
        }
        Some(JsValue::Object(entries)) => entries.clone(),
        _ => IndexMap::new(),
    };
    let dim_mode = |value: Option<&JsValue>| -> DimDisplayMode {
        // DIM_DISPLAY_MODES.includes(v) は from_js
        value
            .and_then(DimDisplayMode::from_js)
            .unwrap_or(DimDisplayMode::Keep)
    };
    let dim_states: &[JsValue] = match dim_raw.get("states") {
        Some(JsValue::Array(items)) => items,
        _ => &[],
    };
    let task_dim = TaskDimOptions {
        states: unique_in_order(
            dim_states
                .iter()
                .filter_map(is_task_mark)
                .map(task_state_of),
        ),
        details: dim_mode(dim_raw.get("details")),
        tags: dim_mode(dim_raw.get("tags")),
    };
    // edgeHighlight: false と書いたときだけ、線をクリックしての強調を使えなくする (`!== false` は Bool(false) だけが偽)
    let edge_highlight = !matches!(options.get("edgeHighlight"), Some(JsValue::Bool(false)));
    let group_highlight = !matches!(options.get("groupHighlight"), Some(JsValue::Bool(false)));

    // legend.display: false で凡例を出さない。一覧で項目を選ぶ (書かれた順ではなく、既定の並び順で出す)。
    // legend.position: 凡例を置く隅。どちらも、使えない値は指定なしとして扱う (診断はスキーマの検証が出す)
    let legend_options = match options.get("legend") {
        Some(JsValue::Object(entries)) => entries,
        _ => &empty,
    };
    let legend: Vec<LegendItem> = match legend_options.get("display") {
        Some(JsValue::Bool(false)) => Vec::new(),
        // wanted.includes(item): 文字列の要素だけが一致しうる
        Some(JsValue::Array(wanted)) => DEFAULT_LEGEND
            .iter()
            .copied()
            .filter(|item| {
                wanted
                    .iter()
                    .any(|value| LegendItem::from_js(value) == Some(*item))
            })
            .collect(),
        _ => DEFAULT_LEGEND.to_vec(),
    };
    // LEGEND_POSITIONS.find(p => p === v) は from_js
    let legend_position = legend_options
        .get("position")
        .and_then(LegendPosition::from_js)
        .unwrap_or(LegendPosition::TopRight);
    let editor = editor_settings_of(options);

    // branches: 色を分ける単位を、著者が起点のノードで指定する。起点の配下は起点の色になり、起点の中の起点はそこから別の色になる。
    // 書かれていないノードには色を付けない (このキーのない文書は、ノードごとに出てきた順で色が決まる)
    let mut branches: Vec<u32> = Vec::new();
    // 同じ表記の重なりはスキーマが拾うので、ここでは別の表記で同じノードを指した場合だけを警告にする
    let mut branch_of: IndexMap<u32, String> = IndexMap::new();
    let items: &[JsValue] = match options.get("branches") {
        Some(JsValue::Array(items)) => items,
        _ => &[],
    };
    for (index, item) in items.iter().enumerate() {
        // 文字列でない要素と空の要素はスキーマが警告にしているので、同じ誤りを二重に出さない
        let JsValue::String(item) = item else {
            continue;
        };
        if js_trim(item).is_empty() {
            continue;
        }
        let branch_path: SourcePath = vec![key("markdag"), key("branches"), PathStep::Index(index)];
        let branch_place =
            |inner: Option<&str>| -> Option<SourcePosition> { locator.value(&branch_path, inner) };
        let outcome = (|| -> Result<(), SelectorError> {
            let selector = resolver.parse_selector(item)?;
            if selector.scope != SelectorScope::SelfScope {
                return Err(SelectorError::new(
                    "option-invalid",
                    format!(
                        "「{item}」は 1 ノードの指定ではありません。枝の起点は 1 ノードで指定します ((X), /*, /** は使えません)"
                    ),
                    item,
                    Some(&format!(
                        "配下をまとめて 1 色にするなら「{}」だけを書きます (配下は起点の色を引き継ぎます)",
                        selector.ref_text
                    )),
                ));
            }
            let id = resolver.resolve_ref(&selector.ref_text)?;
            let written = branch_of.get(&id);
            // 同じ表記の 2 度書きはスキーマが拾うので、ここでは黙って読み飛ばす。
            // 原文の try の中の continue: 本体の残りを飛ばす (規則 2.5)
            if written == Some(item) {
                return Ok(());
            }
            if let Some(written) = written {
                return Err(SelectorError::new(
                    "option-invalid",
                    format!(
                        "「{item}」は「{written}」と同じノードで、すでに枝の起点になっています"
                    ),
                    item,
                    Some("この行は消せます"),
                ));
            }
            branch_of.insert(id, item.clone());
            branches.push(id);
            Ok(())
        })();
        if let Err(error) = outcome {
            let at = branch_place(Some(error.ref_text.as_str()));
            report(
                &mut diagnostics,
                Severity::Warning,
                &error.code,
                format!("markdag.branches: {}", error.message),
                at,
                error.hint,
            );
        }
    }

    // icons: alias の表。$ref のファイルは呼び出し側が読んで extra.icons に渡す (types と同じ)
    let icons = resolve_icons(
        options.get("icons").unwrap_or(&JsValue::Undefined),
        extra.icons.as_ref(),
    );
    report_icon_issues(&mut diagnostics, &locator, icons.issues.iter().cloned());
    // 本文の :alias: のうち表にないもの。印は markdag.icons を書いた文書でしか読まないので、書いていない文書で :word: を
    // 書いても知らせない。$ref のファイルを 1 つでも読めていなければ、どの alias がそこにあったか分からないので、
    // 読めた分だけで判定せず、文書の定義にない alias も知らせない
    // (icons-unresolved が先に出ている。$ref の中身を渡さない呼び出し (MCP で icons を渡さないときなど) で、ここで黙らないと印ごとに警告が並ぶ)。
    // ノードにならない本文 (見出しの直下の引用ブロックなど、図に出ない所) の印も知らせる
    let icons_unresolved = icons
        .issues
        .iter()
        .any(|issue| issue.code == "icons-unresolved");
    // タグの値とグループのロゴ。対応は明示して書くものなので、markdag.icons を書いていない文書でも表にない alias を知らせる
    // (本文の :alias: と違い、ただの文字と取り違えることがない)。$ref が読めていなければ黙るのは本文と同じ
    let uses = attach_tag_icons(
        &mut resolved.keys,
        raw_keys,
        &icons.table,
        !icons_unresolved,
    )
    .into_iter()
    .chain(attach_group_icons(
        &mut groups,
        groups_raw,
        &icons.table,
        !icons_unresolved,
    ));
    report_icon_issues(&mut diagnostics, &locator, uses);
    if let Some(markdown) = markdown
        && options.contains_key("icons")
        && !icons_unresolved
    {
        // PERF(spec): 印を拾うために原文をもう 1 度解析する (本文の書き方の診断の読み直しとは別に)。
        // 解析の結果に印の位置を持たせれば省けるが、ノードの JSON の形 (境界の型) に触るので見送った
        diagnostics.extend(unknown_body_marks(
            crate::parse::body_icon_marks(markdown),
            &icons.table,
        ));
    }

    // 本文の書き方のうち図に出ないもの (上限より深い入れ子、生の HTML の見出し)。原文があるときだけ読み直して知らせる (A-105、A-112)
    if let Some(markdown) = markdown {
        diagnostics.extend(crate::parse::body_diagnostics(markdown));
    }

    let model = GraphModel {
        details_mode,
        legend,
        legend_position,
        edge_highlight,
        group_highlight,
        branches,
        relations,
        suppress_root_line,
        groups,
        groups_of,
        tag_display,
        tag_direction,
        tags_of,
        tag_keys: resolved.keys,
        task_cycle,
        task_dim,
        // 設計文書 (b): hooks はデータ。markdag.rules を宣言の前に並べるのは JS の包み
        hooks: ModelHooks {
            declared: hooks.hooks,
            options: hooks.options,
            rules,
        },
        icons: icons.table,
        editor,
        direction,
        diagnostics,
    };
    (model, direct)
}

/// markdag の下の editor を読む。使えない値の欄だけを既定にし、ほかの欄は読む (診断はスキーマの検証が出す)
fn editor_settings_of(options: &IndexMap<String, JsValue>) -> EditorSettings {
    let defaults = EditorSettings::default();
    let Some(JsValue::Object(editor)) = options.get("editor") else {
        return defaults;
    };
    let segment = match editor.get("segment") {
        Some(JsValue::Object(segment)) => SegmentSettings {
            display: match segment.get("display") {
                Some(JsValue::Bool(display)) => *display,
                _ => defaults.segment.display,
            },
            position: segment
                .get("position")
                .and_then(SegmentPosition::from_js)
                .unwrap_or(defaults.segment.position),
        },
        _ => defaults.segment,
    };
    EditorSettings {
        mode: editor
            .get("mode")
            .and_then(EditorModeSetting::from_js)
            .unwrap_or(defaults.mode),
        default: editor
            .get("default")
            .and_then(EditorStartMode::from_js)
            .unwrap_or(defaults.default),
        segment,
    }
}

/// 原文: buildModel の reaches。閉路の検査のグラフで from から to へ道があるか (深さ優先)
// 規則 2.6 (A-040): successors を捕まえる閉包は、引数にした自由な関数にする (呼ぶ側が successors を書き換えるため)
// 組み立てでは使わない。速い調べ方の答えを比べる相手にする
#[cfg(test)]
pub(super) fn reaches(successors: &IndexMap<u32, Vec<u32>>, from: u32, to: u32) -> bool {
    let mut seen: IndexSet<u32> = IndexSet::from([from]);
    let mut stack: Vec<u32> = vec![from];
    while let Some(current) = stack.pop() {
        if current == to {
            return true;
        }
        for &next in successors.get(&current).map(Vec::as_slice).unwrap_or(&[]) {
            if !seen.contains(&next) {
                seen.insert(next);
                stack.push(next);
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{DeclaredHook, HookSpecEntry, RulesConfig};

    // 期待値は node (vite-node) で src/model/model.ts の Resolver / checkShape / splitPath / normalize を直接呼んで取った
    fn node(
        id: u32,
        parent: Option<u32>,
        depth: u32,
        ref_text: &str,
        ref_id: Option<&str>,
    ) -> OutlineNode {
        OutlineNode {
            id,
            parent,
            depth,
            html: String::new(),
            ref_text: ref_text.to_string(),
            ref_id: ref_id.map(str::to_string),
            groups: Vec::new(),
            tags: Vec::new(),
            milestone: false,
            fold_hint: 0.0,
            lines: None,
            task: None,
            details: None,
        }
    }

    fn tree() -> Vec<OutlineNode> {
        vec![
            node(1, None, 1, "Root", None),
            node(2, Some(1), 2, "設計", Some("design")),
            node(3, Some(2), 3, "画面", None),
            node(4, Some(2), 3, "API", None),
            node(5, Some(1), 2, "実装", None),
            node(6, Some(5), 3, "画面", None),
            node(7, Some(5), 3, "API基盤", None),
            node(8, Some(1), 2, "テスト", Some("dup")),
            node(9, Some(1), 2, "A/B", Some("dup")),
            node(10, Some(1), 2, "(注)x", None),
            node(11, Some(1), 2, "$100 plan", None),
            node(12, Some(1), 2, "", None),
            node(13, Some(7), 4, "ｶﾞ", None),
            node(14, Some(1), 2, "Ca\u{301}fe  au\tlait", None),
            node(15, Some(1), 2, "Caf\u{e9}", None),
        ]
    }

    fn sel(ref_text: &str, scope: SelectorScope) -> Selector {
        Selector {
            ref_text: ref_text.to_string(),
            scope,
        }
    }

    fn err(code: &str, message: &str, ref_text: &str, hint: Option<&str>) -> SelectorError {
        SelectorError::new(code, message.to_string(), ref_text, hint)
    }

    fn resolve(ref_text: &str) -> Result<u32, SelectorError> {
        let nodes = tree();
        Resolver::new(&nodes).resolve_ref(ref_text)
    }

    fn expand(ref_text: &str, scope: SelectorScope) -> Result<Vec<u32>, SelectorError> {
        let nodes = tree();
        Resolver::new(&nodes).expand(&sel(ref_text, scope))
    }

    // 前方一致の候補が 1 つだけのときの誤り (A-217)
    fn prefix_only(ref_text: &str, suggestion: &str) -> SelectorError {
        err(
            "ref-prefix",
            &format!("「{ref_text}」に完全に一致するノードがありません。前方一致では指しません"),
            ref_text,
            Some(&format!("もしかして「{suggestion}」")),
        )
    }

    fn parse(raw: &str) -> Result<Selector, SelectorError> {
        let nodes = tree();
        Resolver::new(&nodes).parse_selector(raw)
    }

    const HINT_NOT_FOUND: &str = "ノードの 1 行目の文字をそのまま書きます (装飾とタグは除いた文字)";
    const HINT_AMBIGUOUS: &str =
        "親のノードを付けて「親/子」と書くか、指したいノードの行末に $id を付けると 1 つに絞れます";

    #[test]
    fn lazy_locks_compile() {
        assert!(BRANCH_WITH_EXPAND.is_match("(A)/*"));
        assert!(REF_ID.is_match("$a-1_b"));
        assert_eq!(SEGMENT_ESCAPE.replace_all(r"a\/b", "$1"), "a/b");
        assert_eq!(SPACES_AND_TABS.replace_all("a \t b", " "), "a b");
    }

    #[test]
    fn normalize_frontmatter_text_cases() {
        assert_eq!(normalize_frontmatter_text(" a \t b "), "a b");
        assert_eq!(normalize_frontmatter_text("Cafe\u{301}"), "Caf\u{e9}");
        // 改行はまとめない (本文の normalize_ref_text との違い)
        assert_eq!(normalize_frontmatter_text("a\nb"), "a\nb");
        assert_eq!(normalize_frontmatter_text("\u{3000}x\u{3000}"), "x");
        // U+00A0 は [ \t] に入らないのでまとめない
        assert_eq!(normalize_frontmatter_text("a\u{a0} b"), "a\u{a0} b");
    }

    #[test]
    fn split_path_cases() {
        let cases: &[(&str, &[&str])] = &[
            ("a/b", &["a", "b"]),
            ("/a", &["", "a"]),
            ("a/", &["a", ""]),
            (r"a\/b", &[r"a\/b"]),
            (r"\/", &[r"\/"]),
            ("a//b", &["a", "", "b"]),
            ("", &[""]),
            ("/", &["", ""]),
            (r"あ/い\/う", &["あ", r"い\/う"]),
        ];
        for (input, expected) in cases {
            assert_eq!(
                split_path(input),
                expected.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                "{input}"
            );
        }
    }

    #[test]
    fn tree_helpers() {
        let nodes = tree();
        let resolver = Resolver::new(&nodes);
        assert_eq!(
            resolver
                .ancestors(13)
                .iter()
                .map(|n| n.id)
                .collect::<Vec<_>>(),
            vec![1, 5, 7]
        );
        assert!(resolver.ancestors(1).is_empty());
        assert_eq!(
            resolver.descendants(1),
            vec![2, 3, 4, 5, 6, 7, 13, 8, 9, 10, 11, 12, 14, 15]
        );
        assert!(resolver.children_of(99).is_empty());
        assert_eq!(resolver.children_of(2), &[3, 4]);
    }

    #[test]
    fn parse_selector_scopes() {
        use SelectorScope::*;
        let cases: &[(&str, &str, SelectorScope)] = &[
            ("A", "A", SelfScope),
            ("  A  ", "A", SelfScope),
            ("(A)", "A", Branch),
            ("( A )", "A", Branch),
            ("()", "", Branch),
            ("\u{3000}(A)\u{3000}", "A", Branch),
            ("A/*", "A", Leaves),
            ("A/**", "A", All),
            ("A/**/*", "A/**", Leaves),
            ("(A", "(A", SelfScope),
            ("A)", "A)", SelfScope),
            ("(A)x/*", "(A)x", Leaves),
            // JS の . は改行に一致しないので括弧と /* の組み合わせの誤りにならない
            ("(A\n)/*", "(A\n)", Leaves),
            ("(A)/*x", "(A)/*x", SelfScope),
        ];
        for (raw, ref_text, scope) in cases {
            assert_eq!(parse(raw), Ok(sel(ref_text, *scope)), "{raw:?}");
        }
    }

    #[test]
    fn parse_selector_syntax_errors() {
        let hint = Some("枝の枠でまとめるか配下に展開するかの、どちらかにします");
        assert_eq!(
            parse("(A)/*"),
            Err(err(
                "relation-syntax",
                "括弧と /* は組み合わせられません: (A)/*",
                "(A)/*",
                hint
            ))
        );
        assert_eq!(
            parse("(A)/**"),
            Err(err(
                "relation-syntax",
                "括弧と /* は組み合わせられません: (A)/**",
                "(A)/**",
                hint
            ))
        );
        assert_eq!(
            parse("/*"),
            Err(err("relation-syntax", "参照が空です: /*", "/*", None))
        );
        assert_eq!(
            parse("/**"),
            Err(err("relation-syntax", "参照が空です: /**", "/**", None))
        );
        // 文面は trim 前の raw、ref は trim 後
        assert_eq!(
            parse("  "),
            Err(err("relation-syntax", "参照が空です:   ", "", None))
        );
        assert_eq!(
            parse(""),
            Err(err("relation-syntax", "参照が空です: ", "", None))
        );
    }

    #[test]
    fn resolve_ref_id_branch() {
        assert_eq!(resolve("$design"), Ok(2));
        assert_eq!(
            resolve("$desgn"),
            Err(err(
                "ref-not-found",
                "$desgn が見つかりません",
                "$desgn",
                Some("もしかして「$design」")
            ))
        );
        assert_eq!(
            resolve("$nothing"),
            Err(err(
                "ref-not-found",
                "$nothing が見つかりません",
                "$nothing",
                Some("本文のノードの行末に $id を書くと、その名前で指せます")
            ))
        );
        assert_eq!(
            resolve("$dup"),
            Err(err(
                "ref-ambiguous",
                "$dup が複数あります",
                "$dup",
                Some("同じ $id を 2 つ以上のノードに書かないようにします")
            ))
        );
        // $id の形でないものは経路として探す
        assert_eq!(
            resolve("$1bad"),
            Err(err(
                "ref-not-found",
                "「$1bad」に一致するノードがありません",
                "$1bad",
                Some(HINT_NOT_FOUND)
            ))
        );
        assert_eq!(
            resolve("$design\n"),
            Err(err(
                "ref-not-found",
                "「$design\n」に一致するノードがありません",
                "$design\n",
                Some(HINT_NOT_FOUND)
            ))
        );
        assert_eq!(resolve("$100 plan"), Ok(11));
    }

    #[test]
    fn resolve_ref_paths() {
        assert_eq!(resolve("Root"), Ok(1));
        assert_eq!(resolve("  Root  "), Ok(1));
        assert_eq!(resolve("設計/画面"), Ok(3));
        assert_eq!(resolve("実装/画面"), Ok(6));
        assert_eq!(resolve("Root/実装/画面"), Ok(6));
        assert_eq!(resolve("Root\t\t/  実装  /画面"), Ok(6));
        assert_eq!(resolve("API"), Ok(4));
        assert_eq!(resolve("設計/API"), Ok(4));
        assert_eq!(resolve("実装/ｶﾞ"), Ok(13));
        assert_eq!(resolve("API基盤/ｶﾞ"), Ok(13));
        // NFC で合成済みの字と一致する
        assert_eq!(resolve("Cafe\u{301}"), Ok(15));
        assert_eq!(
            resolve("設計/ｶﾞ"),
            Err(err(
                "ref-not-found",
                "「設計/ｶﾞ」に一致するノードがありません",
                "設計/ｶﾞ",
                Some(HINT_NOT_FOUND)
            ))
        );
        for bad in ["実装//画面", "/画面", "Root/実装/画面/", r"x\y", "A/B"] {
            assert_eq!(
                resolve(bad),
                Err(err(
                    "ref-not-found",
                    &format!("「{bad}」に一致するノードがありません"),
                    bad,
                    Some(HINT_NOT_FOUND)
                )),
                "{bad}"
            );
        }
    }

    #[test]
    fn resolve_ref_escaped_segments() {
        assert_eq!(resolve(r"A\/B"), Ok(9));
        assert_eq!(resolve(r"\(注)x"), Ok(10));
        assert_eq!(resolve(r"\$100 plan"), Ok(11));
    }

    #[test]
    fn resolve_ref_prefix_candidate_is_not_resolved() {
        // 完全一致だけで引く。前方一致の候補が 1 つなら ref-prefix で候補を示し、ノードは返さない (A-217。旧実装は前方一致で引いた)
        assert_eq!(resolve("R"), Err(prefix_only("R", "Root")));
        assert_eq!(resolve("テス"), Err(prefix_only("テス", "テスト")));
        assert_eq!(
            resolve("実装/API"),
            Err(prefix_only("実装/API", "実装/API基盤"))
        );
        // 祖先の区間の前方一致も候補の書き方で示す (旧実装は祖先の区間を前方一致で通した。TODO の c)
        assert_eq!(resolve("実/画"), Err(prefix_only("実/画", "実装/画面")));
    }

    #[test]
    fn resolve_ref_prefix_candidate_names_ancestors() {
        // 祖先の区間だけが前方一致でも引かない。候補は一致した祖先の名前で書く
        assert_eq!(resolve("実/画面"), Err(prefix_only("実/画面", "実装/画面")));
        assert_eq!(resolve("実装/画"), Err(prefix_only("実装/画", "実装/画面")));
        assert_eq!(
            resolve("R/実/画"),
            Err(prefix_only("R/実/画", "Root/実装/画面"))
        );
        // 候補がなければ ref-not-found
        assert_eq!(
            resolve("実/存在しない"),
            Err(err(
                "ref-not-found",
                "「実/存在しない」に一致するノードがありません",
                "実/存在しない",
                Some(HINT_NOT_FOUND)
            ))
        );
        // 候補の名前の「/」と、先頭の区間の「$」「(」はエスケープして書く
        assert_eq!(resolve(r"A\/"), Err(prefix_only(r"A\/", r"A\/B")));
        assert_eq!(resolve("$100"), Err(prefix_only("$100", r"\$100 plan")));
        assert_eq!(resolve("(注"), Err(prefix_only("(注", r"\(注)x")));
    }

    #[test]
    fn resolve_ref_ambiguous_and_hints() {
        assert_eq!(
            resolve("画面"),
            Err(err(
                "ref-ambiguous",
                "「画面」に一致するノードが 2 個あります (画面、画面)",
                "画面",
                Some(HINT_AMBIGUOUS)
            ))
        );
        assert_eq!(
            resolve("Root/画面"),
            Err(err(
                "ref-ambiguous",
                "「Root/画面」に一致するノードが 2 個あります (画面、画面)",
                "Root/画面",
                Some(HINT_AMBIGUOUS)
            ))
        );
        // 前方一致の候補が 2 つ以上でも ref-prefix で、候補をすべて並べる (A-218 (1)。旧実装は前方一致の ref-ambiguous)
        assert_eq!(
            resolve("AP"),
            Err(err(
                "ref-prefix",
                "「AP」に完全に一致するノードがありません。前方一致では指しません",
                "AP",
                Some("もしかして「API」、「API基盤」")
            ))
        );
        // 空の参照はどのノードにも一致せず、前方一致の候補にもしない (旧実装は空でないすべてのノードに前方一致した)
        assert_eq!(
            resolve(""),
            Err(err(
                "ref-not-found",
                "「」に一致するノードがありません",
                "",
                Some(HINT_NOT_FOUND)
            ))
        );
        assert_eq!(
            resolve("Rot"),
            Err(err(
                "ref-not-found",
                "「Rot」に一致するノードがありません",
                "Rot",
                Some("もしかして「Root」")
            ))
        );
        assert_eq!(
            resolve("Cafe"),
            Err(err(
                "ref-not-found",
                "「Cafe」に一致するノードがありません",
                "Cafe",
                Some("もしかして「Caf\u{e9}」")
            ))
        );
        assert_eq!(
            resolve("Café au lait"),
            Err(err(
                "ref-not-found",
                "「Café au lait」に一致するノードがありません",
                "Café au lait",
                Some("もしかして「Ca\u{301}fe  au\tlait」")
            ))
        );
        for far in ["zzzz", "テスtt"] {
            assert_eq!(
                resolve(far),
                Err(err(
                    "ref-not-found",
                    &format!("「{far}」に一致するノードがありません"),
                    far,
                    Some(HINT_NOT_FOUND)
                ))
            );
        }
    }

    #[test]
    fn expand_scopes() {
        use SelectorScope::*;
        assert_eq!(expand("設計", SelfScope), Ok(vec![2]));
        assert_eq!(expand("設計", Branch), Ok(vec![2]));
        assert_eq!(expand("設計", All), Ok(vec![2, 3, 4]));
        assert_eq!(expand("設計", Leaves), Ok(vec![3, 4]));
        assert_eq!(
            expand("Root", Leaves),
            Ok(vec![3, 4, 6, 13, 8, 9, 10, 11, 12, 14, 15])
        );
        assert_eq!(
            expand("Root", All),
            Ok(vec![1, 2, 3, 4, 5, 6, 7, 13, 8, 9, 10, 11, 12, 14, 15])
        );
    }

    #[test]
    fn expand_errors() {
        use SelectorScope::*;
        let empty_hint = Some("このノード自身を指すなら、末尾の /* を外します");
        assert_eq!(
            expand("設計/画面", Leaves),
            Err(err(
                "selector-empty",
                "「設計/画面/*」は、配下にノードがないので展開できません",
                "設計/画面",
                empty_hint
            ))
        );
        // 前方一致の候補しかない参照は、selector-empty の前に ref-prefix で止まる (旧実装は前方一致で引いて selector-empty。A-217)
        assert_eq!(expand("テ", Leaves), Err(prefix_only("テ", "テスト")));
        assert_eq!(
            expand("画面", Leaves),
            Err(err(
                "ref-ambiguous",
                "「画面」に一致するノードが 2 個あります (画面、画面)",
                "画面",
                Some(HINT_AMBIGUOUS)
            ))
        );
        assert_eq!(
            expand("Missing", All),
            Err(err(
                "ref-not-found",
                "「Missing」に一致するノードがありません",
                "Missing",
                Some(HINT_NOT_FOUND)
            ))
        );
    }

    // 名前のないノードの中身で始まるかの答えが、参照のたびに全部のノードの中身を読む方法と同じになる
    #[test]
    fn nameless_hint_is_the_same_as_reading_every_node() {
        let mut state = 20_261_227_u64;
        let mut below = |limit: u32| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as u32) % limit
        };
        let letters = ["a", "b", "表", "表の", " ", "&amp;", "<b>c</b>", "😀", "é"];
        let mut text = |longest: u32| -> String {
            (0..below(longest))
                .map(|_| letters[below(9) as usize])
                .collect()
        };
        let (mut hinted, mut unhinted) = (0, 0);
        for round in 0..400 {
            let nodes: Vec<OutlineNode> = (1..=1 + round % 30)
                .map(|id| {
                    let name = if id % 4 == 1 { text(3) } else { String::new() };
                    let html = match id % 3 {
                        0 => format!("<p>{}</p>\n<p>{}</p>", text(5), text(3)),
                        1 => format!("<pre><code>{}\n{}</code></pre>", text(5), text(3)),
                        _ => text(5),
                    };
                    let mut node = node(id, (id > 1).then_some(1), 1, &name, None);
                    node.html = html;
                    node
                })
                .collect();
            let index = ReferenceIndex::new(&nodes);
            for _ in 0..20 {
                let last = text(4);
                let mut nameless = nodes.iter().filter(|node| node.ref_text.is_empty());
                let expected = !last.is_empty()
                    && nameless
                        .any(|node| crate::parse::nameless_content(&node.html).starts_with(&last));
                let hint = nameless_hint(&index, &last);
                assert_eq!(hint.is_some(), expected, "{last:?} と {nodes:?}");
                hinted += usize::from(expected);
                unhinted += usize::from(!expected);
            }
        }
        assert!(hinted > 1000 && unhinted > 1000, "{hinted} と {unhinted}");
    }

    // 祖先つきの参照の答えと、前方一致の候補が、名前の合うノードの全部の祖先を調べる方法と同じになる。
    // 並びが先行順でないもの、id の重なるもの、親のいないものも混ぜる
    #[test]
    fn resolver_narrows_ancestors_without_changing_answers() {
        let mut state = 20_261_227_u64;
        let mut below = |limit: u32| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) as u32) % limit
        };
        let names = ["a", "ab", "b", "abc", "bc", ""];
        let (mut found, mut narrowed, mut suggested, mut unsuggested) = (0, 0, 0, 0);
        for round in 0..400 {
            let total = 2 + below(if round % 4 == 0 { 120 } else { 14 });
            let mut nodes = vec![node(1, None, 1, "a", None)];
            let mut open = vec![1];
            for id in 2..=total {
                open.truncate(1 + below(open.len() as u32) as usize);
                let name = names[below(6) as usize];
                nodes.push(node(id, open.last().copied(), 1, name, None));
                open.push(id);
            }
            match round % 5 {
                0 => {
                    for _ in 0..3 {
                        let (one, other) = (below(total) as usize, below(total) as usize);
                        nodes.swap(one, other);
                    }
                }
                1 => {
                    let copied = nodes[below(total) as usize].id;
                    nodes[below(total) as usize].id = copied;
                }
                2 => nodes[below(total) as usize].parent = None,
                3 if below(2) == 0 => nodes[below(total) as usize].parent = Some(total + 9),
                _ => {}
            }
            // 親をたどって戻ってくる並びは、解決の前に止まらない
            let parent_of: IndexMap<u32, Option<u32>> =
                nodes.iter().map(|node| (node.id, node.parent)).collect();
            let looped = |id: u32| {
                std::iter::successors(Some(id), |at| parent_of.get(at).copied().flatten())
                    .nth(nodes.len() + 1)
                    .is_some()
            };
            if nodes.iter().any(|node| looped(node.id)) {
                continue;
            }
            let resolver = Resolver::new(&nodes);
            for _ in 0..30 {
                let segments: Vec<String> = (0..below(4))
                    .map(|_| names[below(6) as usize].to_string())
                    .collect();
                let last = names[below(6) as usize];
                let all: Vec<_> = nodes
                    .iter()
                    .filter(|node| node.ref_text == last && !last.is_empty())
                    .filter_map(|node| {
                        Some((node, resolver.ancestor_matches(node, &segments, true)?))
                    })
                    .collect();
                assert_eq!(
                    resolver.exact_matches(last, &segments).collect::<Vec<_>>(),
                    all
                );
                found += all.len();
                let named = resolver.index.named(last).count();
                narrowed += named - resolver.index.named_under(last, &segments, true).count();

                let suggestions = |exact: bool| -> IndexSet<String> {
                    nodes
                        .iter()
                        .filter(|node| matches_segment(&node.ref_text, last, exact))
                        .filter_map(|node| {
                            let mut names = resolver.ancestor_matches(node, &segments, false)?;
                            names.push(node);
                            let names = names.iter().enumerate();
                            let written: Vec<String> = names
                                .map(|(index, node)| escape_segment(&node.ref_text, index == 0))
                                .collect();
                            Some(written.join("/"))
                        })
                        .collect()
                };
                let wanted = [true, false]
                    .into_iter()
                    .map(suggestions)
                    .find(|found| !found.is_empty() && !last.is_empty())
                    .unwrap_or_default();
                let given = resolver.prefix_suggestions(last, &segments);
                assert_eq!(given, wanted.into_iter().collect::<Vec<_>>());
                suggested += given.len();
                let starting = nodes.iter().filter(|node| node.ref_text.starts_with(last));
                unsuggested +=
                    starting.count() - resolver.index.starting_with_under(last, &segments).count();
            }
        }
        assert!(found > 1000 && narrowed > 1000, "{found} と {narrowed}");
        assert!(
            suggested > 1000 && unsuggested > 1000,
            "{suggested} と {unsuggested}"
        );
    }

    #[test]
    fn resolver_does_not_keep_prefix_resolutions() {
        // 前方一致の候補は記録として残さず、呼ぶたびに同じ誤りを返す (旧実装の takePrefixMatches の記録は A-217 でなくした)
        let nodes = tree();
        let mut resolver = Resolver::new(&nodes);
        assert_eq!(resolver.resolve_ref("R"), Err(prefix_only("R", "Root")));
        assert_eq!(
            resolver.resolve_ref("テス"),
            Err(prefix_only("テス", "テスト"))
        );
        assert_eq!(resolver.resolve_ref("R"), Err(prefix_only("R", "Root")));
        assert_eq!(resolver.resolve_ref("Root"), Ok(1));
    }

    fn term(scopes: &[SelectorScope], ids: &[u32]) -> RelationTerm {
        RelationTerm {
            selectors: scopes.iter().map(|&scope| sel("x", scope)).collect(),
            ids: ids.to_vec(),
        }
    }

    #[test]
    fn check_shape_cases() {
        use RelationKind::*;
        use SelectorScope::*;
        const JOIN: Option<&str> = Some("join は「2 ノード以上 --> 1 ノード」の形を想定しています");
        const FORK: Option<&str> = Some("fork は「1 ノード --> 2 ノード以上」の形を想定しています");
        const CHAIN: Option<&str> = Some("chain は、すべての項が 1 ノードの形を想定しています");
        let cases: Vec<(RelationKind, Vec<RelationTerm>, Option<&str>)> = vec![
            (
                Join,
                vec![
                    term(&[SelfScope, SelfScope], &[1, 2]),
                    term(&[SelfScope], &[3]),
                ],
                None,
            ),
            (
                Join,
                vec![term(&[SelfScope], &[1]), term(&[SelfScope], &[3])],
                JOIN,
            ),
            (
                Join,
                vec![term(&[Branch], &[1]), term(&[SelfScope], &[3])],
                None,
            ),
            (
                Join,
                vec![term(&[Branch, SelfScope], &[1]), term(&[SelfScope], &[3])],
                JOIN,
            ),
            (
                Join,
                vec![
                    term(&[SelfScope, SelfScope], &[1, 2]),
                    term(&[SelfScope], &[3, 4]),
                ],
                JOIN,
            ),
            (
                Join,
                vec![
                    term(&[SelfScope, SelfScope], &[1, 2]),
                    term(&[SelfScope], &[3]),
                    term(&[SelfScope], &[4]),
                ],
                JOIN,
            ),
            // selectors が空なら every は真
            (Join, vec![term(&[], &[]), term(&[SelfScope], &[3])], None),
            (
                Fork,
                vec![
                    term(&[SelfScope], &[1]),
                    term(&[SelfScope, SelfScope], &[2, 3]),
                ],
                None,
            ),
            (
                Fork,
                vec![term(&[SelfScope], &[1]), term(&[All], &[2])],
                FORK,
            ),
            (
                Fork,
                vec![
                    term(&[SelfScope, SelfScope], &[1, 2]),
                    term(&[All], &[2, 3]),
                ],
                FORK,
            ),
            (
                Chain,
                vec![
                    term(&[SelfScope], &[1]),
                    term(&[Branch], &[2]),
                    term(&[SelfScope], &[3]),
                ],
                None,
            ),
            (
                Chain,
                vec![term(&[SelfScope], &[1]), term(&[Leaves], &[2, 3])],
                CHAIN,
            ),
            (
                Chain,
                vec![
                    term(&[SelfScope, SelfScope], &[1, 2]),
                    term(&[SelfScope], &[3]),
                ],
                CHAIN,
            ),
            (
                Chain,
                vec![term(&[All], &[1]), term(&[SelfScope], &[3])],
                CHAIN,
            ),
            (
                Depends,
                vec![term(&[All], &[1, 2]), term(&[Leaves], &[3, 4])],
                None,
            ),
            (Join, vec![], None),
            (Chain, vec![term(&[SelfScope], &[1])], None),
        ];
        for (index, (kind, terms, expected)) in cases.iter().enumerate() {
            assert_eq!(check_shape(*kind, terms), *expected, "case {index}");
        }
    }

    // ---- build_model ----
    // 期待値は、Rust の parse_document が出した nodes と frontmatter を node (vite-node) の src/model/model.ts の buildModel に
    // 渡して取った (2026-09-24)。types は `{ './null.yaml': null, './ok.yaml': { fromOk: { type: 'string' } } }`、
    // hookRefs は d4 だけ `{ './a.js': { beforeFold: 関数, x: 1 }, './b.js': null }` (他は undefined)。
    // hooks は形が違う (設計文書 (b)) ので JSON から外して別に比べる。
    // ただし文字列でない項目を含む一覧の診断の位置は、旧実装 (飛ばしたあとの添字) から配列での元の添字に直した
    // (d2 の readonlyGroups の「bb」「zz」、d3 の types.$ref の「./missing.yaml」「./null.yaml」。docs/ignore/bugs/TODO.md の e と f)

    const D1_SOURCE: &str = r##"---
markdag:
  relations:
    chain:
      - Root --> Root
      - Root --> 設計
      - 画面 --> 設計
      - 設計/画 --> テス
      - Missing --> (Root)/*
      - Missing & (Root)/* --> 設計
    join: (設計) & 実装 --> テスト
    fork: 設計 --> 実装/API/*
    depends: " --> 設計"
    bogus: a --> b
---
# Root
## 設計
### 画面
## 実装
### 画面
### API
## テスト
"##;
    // node の buildModel の出力 (hooks を除く): {"hooks": [], "options": {}}。
    // ただし前方一致の参照 (設計/画、テス) は A-217 で引かなくなったので、その 2 件の info を 1 件の ref-prefix の warning に、式の線をなしに直した
    const D1_MODEL: &str = r##"{"detailsMode":null,"legend":["groups","branches"],"legendPosition":"top-right","edgeHighlight":true,"groupHighlight":true,"branches":[],"relations":[{"kind":"join","source":2,"target":7,"origin":"(設計) & 実装 --> テスト"},{"kind":"join","source":4,"target":7,"origin":"(設計) & 実装 --> テスト"}],"suppressRootLine":[7],"groups":[],"groupsOf":[[1,[]],[2,[]],[3,[]],[4,[]],[5,[]],[6,[]],[7,[]]],"tagDisplay":"always","tagsOf":[[1,[]],[2,[]],[3,[]],[4,[]],[5,[]],[6,[]],[7,[]]],"tagKeys":[],"taskCycle":[" ","x"],"taskDim":{"states":[],"details":"keep","tags":"keep"},"diagnostics":[{"severity":"warning","code":"relation-unknown-key","message":"markdag.relations のキー「bogus」は使えません (fork, join, chain, depends)","at":{"line":14,"column":5,"length":5},"hint":"relations に書けるのは fork, join, chain, depends です"},{"severity":"error","code":"self-loop","message":"始点と終点が同じです: Root --> Root","at":{"line":5,"column":9,"length":13},"hint":null},{"severity":"warning","code":"duplicate-edge","message":"同じ線がすでにあります: Root --> 設計","at":{"line":6,"column":18,"length":2},"hint":"この向きの線はすでにあります。重なった指定を消せます"},{"severity":"error","code":"ref-ambiguous","message":"「画面 --> 設計」: 「画面」に一致するノードが 2 個あります (画面、画面)","at":{"line":7,"column":9,"length":2},"hint":"親のノードを付けて「親/子」と書くか、指したいノードの行末に $id を付けると 1 つに絞れます"},{"severity":"warning","code":"ref-prefix","message":"「設計/画 --> テス」: 「設計/画」に完全に一致するノードがありません。前方一致では指しません","at":{"line":8,"column":9,"length":4},"hint":"もしかして「設計/画面」"},{"severity":"error","code":"ref-not-found","message":"「Missing --> (Root)/*」: 「Missing」に一致するノードがありません","at":{"line":9,"column":9,"length":7},"hint":"ノードの 1 行目の文字をそのまま書きます (装飾とタグは除いた文字)"},{"severity":"error","code":"relation-syntax","message":"「Missing & (Root)/* --> 設計」: 括弧と /* は組み合わせられません: (Root)/*","at":{"line":10,"column":19,"length":8},"hint":"枝の枠でまとめるか配下に展開するかの、どちらかにします"},{"severity":"warning","code":"not-supported","message":"(X) の枝の枠は未対応です。X 自身から線を出します","at":{"line":11,"column":11,"length":17},"hint":null},{"severity":"error","code":"selector-empty","message":"「設計 --> 実装/API/*」: 「実装/API/*」は、配下にノードがないので展開できません","at":{"line":12,"column":18,"length":6},"hint":"このノード自身を指すなら、末尾の /* を外します"},{"severity":"error","code":"relation-syntax","message":"「 --> 設計」: 参照が空です: ","at":{"line":13,"column":14,"length":9},"hint":null}]}"##;

    const D2_SOURCE: &str = r##"---
markdag:
  groups:
    b:
      label: B群
      color: "#f00"
      boundary: true
      members: [設計, (実装), 実, 7]
    g2:
      members:
        - テスト/**
    a: {}
  branches:
    - 設計
    - $impl
    - 実装
    - 実装
    - 設計/*
    - テ
    - Missing
  rules:
    taskToggle:
      readonlyGroups: [1, bb, zz]
---
# Root
## 設計 %c
### 画面 %a
## 実装 $impl
### 画面
## テスト %c
### 項目 %b
"##;
    // node の buildModel の出力 (hooks を除く): {"hooks": [{"ref": "markdag.rules", "exports": ["beforeTaskToggle"]}], "options": {}}。
    // ただし前方一致の members の「実」と branches の「テ」は A-217 で引かなくなったので、ref-prefix の warning にし、所属と枝の起点から外した
    const D2_MODEL: &str = r##"{"detailsMode":null,"legend":["groups","branches"],"legendPosition":"top-right","edgeHighlight":true,"groupHighlight":true,"branches":[2,4],"relations":[],"suppressRootLine":[],"groups":[{"id":"b","label":"B群","color":"#f00","boundary":true,"defined":true},{"id":"g2","label":"g2","color":null,"boundary":false,"defined":true},{"id":"a","label":"a","color":null,"boundary":false,"defined":true},{"id":"c","label":"c","color":null,"boundary":false,"defined":false}],"groupsOf":[[1,[]],[2,["b","c"]],[3,["b","a","c"]],[4,[]],[5,[]],[6,["g2","c"]],[7,["b","g2","c"]]],"tagDisplay":"always","tagsOf":[[1,[]],[2,[]],[3,[]],[4,[]],[5,[]],[6,[]],[7,[]]],"tagKeys":[],"taskCycle":[" ","x"],"taskDim":{"states":[],"details":"keep","tags":"keep"},"diagnostics":[{"severity":"warning","code":"group-invalid","message":"markdag.groups.b.members[3] は文字列で書きます (7)","at":{"line":8,"column":30,"length":1},"hint":"ノードの 1 行目の文字をそのまま書きます (装飾とタグは除いた文字)"},{"severity":"warning","code":"option-invalid","message":"markdag.branches[3] は前にも書かれています (\"実装\")","at":{"line":17,"column":7,"length":2},"hint":"同じ行が 2 回あります。重なった行は消せます"},{"severity":"warning","code":"option-invalid","message":"markdag.rules.taskToggle.readonlyGroups[0] は文字列で書きます (1)","at":{"line":23,"column":24,"length":1},"hint":"本文の %名前 や markdag.groups のキーと同じ名前を、% なしで書きます"},{"severity":"warning","code":"group-invalid","message":"markdag.groups.b.members「(実装)」: members に (X) は書けません","at":{"line":8,"column":21,"length":4},"hint":"括弧を外して書きます"},{"severity":"warning","code":"ref-prefix","message":"markdag.groups.b.members「実」: 「実」に完全に一致するノードがありません。前方一致では指しません","at":{"line":8,"column":27,"length":1},"hint":"もしかして「実装」"},{"severity":"warning","code":"option-invalid","message":"markdag.rules.taskToggle.readonlyGroups: グループ「bb」は、この文書のどのノードにも付いていません","at":{"line":23,"column":27,"length":2},"hint":"もしかして「b」"},{"severity":"warning","code":"option-invalid","message":"markdag.rules.taskToggle.readonlyGroups: グループ「zz」は、この文書のどのノードにも付いていません","at":{"line":23,"column":31,"length":2},"hint":"本文で %名前 を付けるか、markdag.groups に定義します"},{"severity":"warning","code":"option-invalid","message":"markdag.branches: 「実装」は「$impl」と同じノードで、すでに枝の起点になっています","at":{"line":16,"column":7,"length":2},"hint":"この行は消せます"},{"severity":"warning","code":"option-invalid","message":"markdag.branches: 「実装」は「$impl」と同じノードで、すでに枝の起点になっています","at":{"line":17,"column":7,"length":2},"hint":"この行は消せます"},{"severity":"warning","code":"option-invalid","message":"markdag.branches: 「設計/*」は 1 ノードの指定ではありません。枝の起点は 1 ノードで指定します ((X), /*, /** は使えません)","at":{"line":18,"column":7,"length":4},"hint":"配下をまとめて 1 色にするなら「設計」だけを書きます (配下は起点の色を引き継ぎます)"},{"severity":"warning","code":"ref-prefix","message":"markdag.branches: 「テ」に完全に一致するノードがありません。前方一致では指しません","at":{"line":19,"column":7,"length":1},"hint":"もしかして「テスト」"},{"severity":"warning","code":"ref-not-found","message":"markdag.branches: 「Missing」に一致するノードがありません","at":{"line":20,"column":7,"length":7},"hint":"ノードの 1 行目の文字をそのまま書きます (装飾とタグは除いた文字)"}]}"##;

    const D3_SOURCE: &str = r##"---
markdag:
  types:
    $ref: [1, ./missing.yaml, ./null.yaml, ./ok.yaml]
    size: { type: enum, values: [S, M] }
  tags:
    display: hover
    lint: error
    unknownKey: deny
    keys:
      size: size
      owner: { type: fromOk }
  tasks:
    cycle: ['x']
    dim: ['x', '-', 'x', 'q']
  details:
    display: click
  legend:
    display: [branches, nope]
    position: bottom-left
  edgeHighlight: "false"
  groupHighlight: false
---
# Root
## A #size:L #owner:me #who:x
- [x] done
"##;
    // node の buildModel の出力 (hooks を除く): {"hooks": [], "options": {}}
    const D3_MODEL: &str = r##"{"detailsMode":"click","legend":["branches"],"legendPosition":"bottom-left","edgeHighlight":true,"groupHighlight":false,"branches":[],"relations":[],"suppressRootLine":[],"groups":[],"groupsOf":[[1,[]],[2,[]],[3,[]]],"tagDisplay":"hover","tagsOf":[[1,[]],[2,[{"key":"size","values":["L"],"at":{"line":25,"column":6,"length":7}},{"key":"owner","values":["me"],"at":{"line":25,"column":14,"length":9}},{"key":"who","values":["x"],"at":{"line":25,"column":24,"length":6}}]],[3,[]]],"tagKeys":[{"key":"size","alternatives":[{"primitive":"string"}],"multiple":false,"unique":false,"description":null},{"key":"owner","alternatives":[],"multiple":false,"unique":false,"description":null}],"taskCycle":[" ","x"],"taskDim":{"states":["done","canceled"],"details":"keep","tags":"keep"},"diagnostics":[{"severity":"warning","code":"type-invalid","message":"markdag.types.$ref[0] は文字列で書きます (1)","at":{"line":4,"column":12,"length":1},"hint":"「./types.yaml」のように、文書からの相対パスを文字列で書きます"},{"severity":"warning","code":"type-invalid","message":"markdag.tags.keys.size はキーと値の組で書きます (\"size\")","at":{"line":11,"column":13,"length":4},"hint":"タグのキーの下に type と制約、multiple, unique, description を字下げして書きます"},{"severity":"warning","code":"option-invalid","message":"markdag.tasks.dim[2] は前にも書かれています (\"x\")","at":{"line":15,"column":21,"length":3},"hint":"同じ行が 2 回あります。重なった行は消せます"},{"severity":"warning","code":"option-invalid","message":"markdag.tasks.dim[3] に指定できるのは  , /, x, - です (\"q\")","at":{"line":15,"column":26,"length":3},"hint":"もしかして「 」"},{"severity":"warning","code":"option-invalid","message":"markdag.legend.display[1] に指定できるのは groups, branches です (\"nope\")","at":{"line":19,"column":25,"length":4},"hint":"凡例に出せるのは groups と branches です"},{"severity":"warning","code":"option-invalid","message":"markdag.edgeHighlight は真偽値で書きます (\"false\")","at":{"line":21,"column":18,"length":7},"hint":"使わないなら false と書きます。yes は YAML では文字列になります"},{"severity":"warning","code":"types-unresolved","message":"markdag.types.$ref「./missing.yaml」を読めなかったので、その中の型は使えません (その型を使うキーは検査しません)","at":{"line":4,"column":15,"length":14},"hint":"呼び出し側が読んで buildModel の types に渡します (npm run check は文書の場所からの相対で読みます)"},{"severity":"warning","code":"types-unresolved","message":"markdag.types.$ref「./null.yaml」を読めなかったので、その中の型は使えません (その型を使うキーは検査しません)","at":{"line":4,"column":31,"length":11},"hint":"ファイルが YAML のキーと値の組として読めるか確かめます"},{"severity":"error","code":"tag-unknown-key","message":"「A」の #who:x は、markdag.tags.keys に定義のないキーです","at":{"line":25,"column":24,"length":6},"hint":"keys に定義するか、unknownKey を allow にします"},{"severity":"warning","code":"option-invalid","message":"markdag.tasks.cycle: クリックで進む順は、記号を 2 つ以上並べます","at":{"line":14,"column":5,"length":12},"hint":"未完了と完了の行き来なら書かずに済みます。作業中を挟むなら [' ', '/', 'x'] と書きます"}]}"##;

    const D4_SOURCE: &str = r##"---
markdag:
  types:
    $ref: ./missing.yaml
  tasks:
    dim: { states: ['/'], details: never, tags: bogus }
  legend:
    display: false
  hooks:
    $ref: [./a.js, ./b.js, ./c.js]
    options: { k: 1 }
---
# Root
## A
"##;
    // node の buildModel の出力 (hooks を除く): {"hooks": [{"ref": "./a.js", "exports": ["beforeFold"]}], "options": {"k": 1}}
    const D4_MODEL: &str = r##"{"detailsMode":null,"legend":[],"legendPosition":"top-right","edgeHighlight":true,"groupHighlight":true,"branches":[],"relations":[],"suppressRootLine":[],"groups":[],"groupsOf":[[1,[]],[2,[]]],"tagDisplay":"always","tagsOf":[[1,[]],[2,[]]],"tagKeys":[],"taskCycle":[" ","x"],"taskDim":{"states":["doing"],"details":"never","tags":"keep"},"diagnostics":[{"severity":"warning","code":"option-invalid","message":"markdag.tasks.dim.tags に指定できるのは keep, hover, click, never です (\"bogus\")","at":{"line":6,"column":49,"length":5},"hint":"keep, hover, click, never のどれかを書きます"},{"severity":"warning","code":"types-unresolved","message":"markdag.types.$ref「./missing.yaml」を読めなかったので、その中の型は使えません (その型を使うキーは検査しません)","at":{"line":4,"column":11,"length":14},"hint":"呼び出し側が読んで buildModel の types に渡します (npm run check は文書の場所からの相対で読みます)"},{"severity":"warning","code":"hooks-unresolved","message":"markdag.hooks.$ref「./b.js」は読み込まれていないので、このフックは動きません","at":{"line":10,"column":20,"length":6},"hint":"モジュールとして読めるか (名前付きの export があるか) 確かめます"},{"severity":"warning","code":"hooks-unresolved","message":"markdag.hooks.$ref「./c.js」は読み込まれていないので、このフックは動きません","at":{"line":10,"column":28,"length":6},"hint":"呼び出し側が import して render の hookRefs に渡します (信頼できる文書のときだけ)"}]}"##;
    fn types_option() -> IndexMap<String, JsValue> {
        let ok: JsValue =
            serde_json::from_str(r#"{ "fromOk": { "type": "string" } }"#).expect("テストの JSON");
        IndexMap::from([
            ("./null.yaml".to_string(), JsValue::Null),
            ("./ok.yaml".to_string(), ok),
        ])
    }

    fn built(source: &str, hook_refs: Option<HookSpec>) -> GraphModel {
        let parsed = crate::parse::parse_document(source);
        build_model(
            &parsed.nodes,
            &parsed.frontmatter,
            Some(source),
            &ModelOptions {
                types: Some(types_option()),
                hook_refs,
                icons: None,
            },
        )
    }

    fn without_hooks(model: &GraphModel) -> serde_json::Value {
        let mut value = serde_json::to_value(model).expect("GraphModel は JSON に書ける");
        if let Some(entries) = value.as_object_mut() {
            entries.shift_remove("hooks");
        }
        value
    }

    fn assert_model(source: &str, hook_refs: Option<HookSpec>, expected: &str) -> GraphModel {
        let model = built(source, hook_refs);
        let expected: serde_json::Value = serde_json::from_str(expected).expect("期待値の JSON");
        let actual = without_hooks(&model);
        // 差の見やすさのために diagnostics を 1 件ずつ先に比べる
        let wanted = expected["diagnostics"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let got = actual["diagnostics"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for (index, (want, got)) in wanted.iter().zip(got.iter()).enumerate() {
            assert_eq!(got, want, "diagnostics[{index}]");
        }
        assert_eq!(got.len(), wanted.len(), "diagnostics の件数");
        assert_eq!(actual, expected);
        model
    }

    #[test]
    fn build_model_relations_cycles_and_selector_errors() {
        // self-loop、duplicate-edge、ref-ambiguous、ref-prefix (前方一致の候補しかない参照は線を引かず warning)、項をまたがない ref-not-found と
        // 同じ項の中の relation-syntax (規則 2.3 の段ごとの collect)、not-supported は 1 度だけ、selector-empty、
        // 空の参照の relation-syntax (ref は空文字なので place は式の全体を指す)、知らない種類の bogus は読まない
        let model = assert_model(D1_SOURCE, None, D1_MODEL);
        assert_eq!(
            model.hooks,
            ModelHooks {
                declared: vec![],
                options: JsValue::Object(IndexMap::new()),
                rules: None
            }
        );
    }

    #[test]
    fn build_model_groups_branches_and_rules() {
        // members の (X) は group-invalid、前方一致の候補しかない members と branches は ref-prefix、定義のないグループの順と継承、branches の重複 (別の表記で
        // 同じノードを指す $impl と 実装 は警告。2 つ目の 実装 も 1 つ目が警告で登録されないので同じ警告)、
        // scope が self でない指定、rules の readonlyGroups の closest と配列での元の添字 (旧実装は filter 後の添字)。
        // 同じ表記の 2 度目が成功する経路 (try の中の continue) は build_model_branches_same_spelling_skips_to_finally
        let model = assert_model(D2_SOURCE, None, D2_MODEL);
        assert_eq!(
            model.hooks.rules,
            Some(RulesConfig {
                require_upstream_done: false,
                readonly_groups: vec!["bb".to_string(), "zz".to_string()],
                keep_milestones_open: false,
            })
        );
        assert!(model.hooks.declared.is_empty());
    }

    const D5_SOURCE: &str = r##"---
markdag:
  branches:
    - 実装
    - テ
    - 実装
    - テ
---
# Root
## 設計
## 実装
## テスト
"##;
    // node の buildModel の出力 (hooks を除く): {"hooks": [], "options": {}}。nodes は D5_SOURCE の見出しと同じ 4 件を手で組んで渡した。
    // ただし前方一致の「テ」は A-217 で引かなくなったので、2 件の info を ref-prefix の warning に、branches を [3] に直した
    const D5_MODEL: &str = r##"{"detailsMode":null,"legend":["groups","branches"],"legendPosition":"top-right","edgeHighlight":true,"groupHighlight":true,"branches":[3],"relations":[],"suppressRootLine":[],"groups":[],"groupsOf":[[1,[]],[2,[]],[3,[]],[4,[]]],"tagDisplay":"always","tagsOf":[[1,[]],[2,[]],[3,[]],[4,[]]],"tagKeys":[],"taskCycle":[" ","x"],"taskDim":{"states":[],"details":"keep","tags":"keep"},"diagnostics":[{"severity":"warning","code":"option-invalid","message":"markdag.branches[2] は前にも書かれています (\"実装\")","at":{"line":6,"column":7,"length":2},"hint":"同じ行が 2 回あります。重なった行は消せます"},{"severity":"warning","code":"option-invalid","message":"markdag.branches[3] は前にも書かれています (\"テ\")","at":{"line":7,"column":7,"length":1},"hint":"同じ行が 2 回あります。重なった行は消せます"},{"severity":"warning","code":"ref-prefix","message":"markdag.branches: 「テ」に完全に一致するノードがありません。前方一致では指しません","at":{"line":5,"column":7,"length":1},"hint":"もしかして「テスト」"},{"severity":"warning","code":"ref-prefix","message":"markdag.branches: 「テ」に完全に一致するノードがありません。前方一致では指しません","at":{"line":7,"column":7,"length":1},"hint":"もしかして「テスト」"}]}"##;

    #[test]
    fn build_model_branches_same_spelling_skips_to_finally() {
        // 同じ表記の 2 度目は解決に成功し、try の中の continue で登録を飛ばす (実装 の 2 度目は model 層の警告なし。
        // 重複の警告はスキーマの 2 件だけ)。前方一致の候補しかない テ は 2 度とも ref-prefix の warning で、枝の起点にならない (A-217)
        assert_model(D5_SOURCE, None, D5_MODEL);
    }

    // 名前を持たないノードの中身の文字で指したときの ref-not-found の hint (A-219)
    fn nameless_hint_of(text: &str) -> String {
        format!(
            "「{text}」は名前を持たないノードの中の文字です。名前はノードの 1 行目の文字なので、1 行目が空の項目 (と見出しの直下の表やコード) は文字では指せません。1 行目にラベルを書くか (表やコードはラベルの項目の 2 行目以降に書きます)、1 行目の行末に $id を付けて $id で指します"
        )
    }

    #[test]
    fn build_model_nameless_nodes_are_found_only_by_label_or_id() {
        let source = concat!(
            "---\nmarkdag:\n  relations:\n    chain:\n",
            "      - 集計表 --> x\n",
            "      - $note --> $imp\n",
            "      - a b --> x\n",
            "      - code --> x\n",
            "      - inner --> x\n",
            "      - '\"<b>重要</b> 作業\" --> x'\n",
            "      - 集計表 a --> x\n",
            "  groups:\n    g:\n      members: [R/**]\n",
            "---\n# R\n\n",
            "- 集計表\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n",
            "-\n  | a b | c |\n  |---|---|\n  | 1 | 2 |\n",
            "- $note\n  <div>inner</div>\n",
            "- <b>重要</b> 作業 $imp\n",
            "- x\n",
            "-\n  ```\n  code\n  ```\n",
        );
        let model = built(source, None);
        let relations: Vec<(u32, u32)> = model
            .relations
            .iter()
            .map(|relation| (relation.source, relation.target))
            .collect();
        // ラベルの行、$id、1 行目の生の HTML を書いたままの名前 (「/」を含むので " で囲む) で指せる。名前を持たないノードも R/** には入る
        assert_eq!(relations, [(2, 6), (4, 5), (5, 6)]);
        assert!(
            model
                .groups_of
                .values()
                .skip(1)
                .all(|groups| groups == &["g".to_string()])
        );
        let found: Vec<(String, Option<String>)> = model
            .diagnostics
            .iter()
            .map(|item| (item.code.clone(), item.hint.clone()))
            .collect();
        let not_found = |hint: String| ("ref-not-found".to_string(), Some(hint));
        assert_eq!(
            found,
            [
                not_found(nameless_hint_of("a b")),
                not_found(nameless_hint_of("code")),
                not_found(nameless_hint_of("inner")),
                // ラベルとブロックの文字は連結しないので「集計表 a」はどのノードでもない
                not_found(HINT_NOT_FOUND.to_string()),
            ]
        );
    }

    #[test]
    fn quoted_terms_split_and_unescape() {
        // 項の頭の " から閉じの " までが 1 つの名前。頭でない " はふつうの字
        assert_eq!(
            split_outside_quotes(r#""a --> b" --> c & "d & e""#, &ARROW),
            Ok(vec![r#""a --> b""#, r#"c & "d & e""#])
        );
        assert_eq!(
            split_outside_quotes(r#"c & "d & e""#, &AMPERSAND),
            Ok(vec!["c", r#""d & e""#])
        );
        assert_eq!(
            split_outside_quotes(r#"say "hi" --> x"#, &ARROW),
            Ok(vec![r#"say "hi""#, "x"])
        );
        assert_eq!(split_outside_quotes(r#""open --> x"#, &ARROW), Err(0));
        // 区間ごとに囲める。囲んだ区間の「/」「\」は書いたまま (\" と \\ だけを戻す)
        assert_eq!(
            path_segments(r#"P/"a/b \"c\" \\ $d""#),
            Ok(vec!["P".to_string(), r#"a/b "c" \ $d"#.to_string()])
        );
        assert_eq!(
            path_segments(r"CI\/CD/x"),
            Ok(vec!["CI/CD".to_string(), "x".to_string()])
        );
    }

    #[test]
    fn build_model_quoted_terms_are_one_name() {
        // " で囲んだ項は 1 つの名前。中の -->、&、/、$ は区切りや id として読まない。中の " は \" (A-219)
        let source = concat!(
            "---\nmarkdag:\n  relations:\n    chain:\n",
            "      - '\"A --> B\" --> \"R & D\"'\n",
            "      - '\"say \\\"hi\\\"\" --> x'\n",
            "      - '\"CI/CD\" & \"$100 budget\" --> x'\n",
            "      - '\"名前 <!-- メモ -->\" --> P/\"子 & 孫\"'\n",
            "      - '\"A --> B\"/* --> x'\n",
            "      - '\"閉じない --> x'\n",
            "  groups:\n    g:\n      members: ['\"R & D\"', '\"CI/CD\"']\n",
            "  branches: ['\"A --> B\"']\n",
            "---\n# R\n\n",
            "- A --> B\n  - leaf\n",
            "- R & D\n",
            "- say \"hi\"\n",
            "- CI/CD\n",
            "- \\$100 budget\n",
            "- 名前 <!-- メモ -->\n",
            "- P\n  - 子 & 孫\n",
            "- x\n",
        );
        let model = built(source, None);
        let relations: Vec<(u32, u32)> = model
            .relations
            .iter()
            .map(|relation| (relation.source, relation.target))
            .collect();
        assert_eq!(
            relations,
            [(2, 4), (5, 11), (6, 11), (7, 11), (8, 10), (3, 11)]
        );
        assert_eq!(model.groups_of.get(&4), Some(&vec!["g".to_string()]));
        assert_eq!(model.groups_of.get(&6), Some(&vec!["g".to_string()]));
        assert_eq!(model.branches, [2]);
        let found: Vec<(&str, &str)> = model
            .diagnostics
            .iter()
            .map(|item| (item.code.as_str(), item.message.as_str()))
            .collect();
        let chain_shape = "chain は、すべての項が 1 ノードの形を想定しています";
        assert_eq!(
            found,
            [
                (
                    "shape-mismatch",
                    &format!("「\"CI/CD\" & \"$100 budget\" --> x」: {chain_shape}") as &str
                ),
                (
                    "shape-mismatch",
                    &format!("「\"A --> B\"/* --> x」: {chain_shape}") as &str
                ),
                (
                    "relation-syntax",
                    "「\"閉じない --> x」: 「\"閉じない --> x」の \" が閉じていません"
                ),
            ]
        );
    }

    #[test]
    fn build_model_prefix_candidates_are_warnings_whatever_their_count() {
        // 前方一致の候補は数によらず ref-prefix の warning で、候補をすべて示す。線、所属、枝の起点は足さない (A-218 (1))
        let source = concat!(
            "---\nmarkdag:\n  relations:\n    chain:\n      - Rel --> x\n",
            "  groups:\n    g:\n      members: [Rel]\n",
            "  branches: [Rel]\n",
            "---\n# R\n\n- Release\n- Relax\n- A --> B\n- x\n",
        );
        let model = built(source, None);
        assert!(model.relations.is_empty());
        assert!(model.branches.is_empty());
        assert!(model.groups_of.values().all(Vec::is_empty));
        let found: Vec<(Severity, &str, Option<&str>)> = model
            .diagnostics
            .iter()
            .map(|item| (item.severity, item.code.as_str(), item.hint.as_deref()))
            .collect();
        let both = Some("もしかして「Release」、「Relax」");
        assert_eq!(
            found,
            [
                (Severity::Warning, "ref-prefix", both),
                (Severity::Warning, "ref-prefix", both),
                (Severity::Warning, "ref-prefix", both),
            ]
        );
        // 候補の名前が区切りを含むなら " で囲んで示す
        let quoted = built(
            "---\nmarkdag:\n  relations:\n    chain:\n      - A --> x\n---\n# R\n\n- A --> B\n- x\n",
            None,
        );
        assert_eq!(
            quoted
                .diagnostics
                .first()
                .and_then(|item| item.hint.as_deref()),
            Some("もしかして「\"A --> B\"」")
        );
    }

    const NUMERIC_GROUPS_SOURCE: &str =
        include_str!("../../../../testdata/judge/corpus/edge-numeric-group-keys.md");

    // 決定 8 (a) の並び: groups は YAML に書かれた順 (007 は 7、1.0 は 1 のキー)。旧実装は整数に見えるキーを先頭へ並べて
    // [1, 7, 2024, b, a]。groupsOf も同じ order で並べる。要素と各値は審判の期待値と同じ
    fn assert_numeric_groups_in_written_order(model: &GraphModel) {
        let group = |id: &str, label: &str| GroupDef {
            id: id.to_string(),
            label: label.to_string(),
            color: None,
            boundary: false,
            defined: true,
            icon: None,
            direction: None,
        };
        assert_eq!(
            model.groups,
            vec![
                group("b", "B"),
                group("2024", "年"),
                group("a", "A"),
                group("7", "七"),
                group("1", "一点零")
            ]
        );
        let names = |list: &[&str]| {
            list.iter()
                .map(|name| name.to_string())
                .collect::<Vec<String>>()
        };
        assert_eq!(
            model.groups_of,
            IndexMap::from([
                (1, names(&[])),
                (2, names(&["b", "1"])),
                (3, names(&["2024", "a"])),
                (4, names(&["7"]))
            ])
        );
        assert_eq!(model.diagnostics, Vec::new());
    }

    #[test]
    fn build_model_numeric_group_keys_follow_written_order() {
        // nodes は解析の層から取り、frontmatter は同じ文書の YAML を書かれた順のまま組む
        // (解析の層を通す形は下の parse_then_build_model_numeric_group_keys_follow_written_order)
        let parsed = crate::parse::parse_document(NUMERIC_GROUPS_SOURCE);
        let frontmatter: JsValue = serde_json::from_str(
            r#"{ "markdag": { "groups": {
                "b": { "label": "B" },
                "2024": { "label": "年", "members": ["Two"] },
                "a": { "label": "A" },
                "7": { "label": "七", "members": ["Seven"] },
                "1": { "label": "一点零", "members": ["One"] }
            } } }"#,
        )
        .expect("テストの JSON");
        let model = build_model(
            &parsed.nodes,
            &frontmatter,
            Some(NUMERIC_GROUPS_SOURCE),
            &ModelOptions::default(),
        );
        assert_numeric_groups_in_written_order(&model);
    }

    #[test]
    fn parse_then_build_model_numeric_group_keys_follow_written_order() {
        assert_numeric_groups_in_written_order(&built(NUMERIC_GROUPS_SOURCE, None));
    }

    #[test]
    fn build_model_types_tags_tasks_and_legend() {
        // $ref の配列での元の添字 (./missing.yaml の types-unresolved は $ref[1]。旧実装は filter 後の添字で $ref[0] の 1 を指した)、
        // Null と渡していないものの hint の違い、tags の lint と unknownKey、tasks.cycle の長さ、dim の配列の形、
        // legend の一覧と位置、`edgeHighlight: "false"` は真のまま
        assert_model(D3_SOURCE, None, D3_MODEL);
    }

    // 診断の at だけを (code, 行, 桁, 長さ) で並べる
    fn positions(model: &GraphModel, code: &str) -> Vec<(u32, u32, u32)> {
        model
            .diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.code == code)
            .filter_map(|diagnostic| diagnostic.at.as_ref())
            .map(|at| (at.line, at.column, at.length))
            .collect()
    }

    #[test]
    fn build_model_icons_table_and_diagnostics() {
        let source = concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    $ref: ./team.yaml\n",
            "    color: original\n",
            "    github: simple-icons:github\n",
            "    vm: { ref: ./azure/vm.svg, color: mono }\n",
            "    shot: ./shot.png\n",
            "    Bad: logos:aws\n",
            "    none:\n",
            "---\n",
            "# R\n",
        );
        let parsed = crate::parse::parse_document(source);
        let team: JsValue = serde_json::from_str(
            r#"{ "github": "logos:github-icon", "k8s": "simple-icons:kubernetes" }"#,
        )
        .expect("テストの JSON");
        let model = build_model(
            &parsed.nodes,
            &parsed.frontmatter,
            Some(source),
            &ModelOptions {
                icons: Some(IndexMap::from([("./team.yaml".to_string(), team)])),
                ..ModelOptions::default()
            },
        );
        // png は SVG でないので使えない、Bad は名前が不正、none は値がない (スキーマが知らせる)
        let found: Vec<(&str, &str)> = model
            .diagnostics
            .iter()
            .map(|item| (item.code.as_str(), item.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                (
                    "icon-invalid",
                    "markdag.icons.none には 文字列、キーと値の組 のどれかを書きます (null)"
                ),
                (
                    "icon-invalid",
                    "markdag.icons.shot「./shot.png」: 画像は SVG だけ使えます (.png は使えません)"
                ),
                (
                    "icon-invalid",
                    "markdag.icons のキー「Bad」は alias の名前に使えません"
                ),
            ]
        );
        // 名前の誤りはキーの位置、値の誤りは値の位置を指す
        assert_eq!(
            positions(&model, "icon-invalid"),
            [(10, 5, 5), (8, 11, 10), (9, 5, 3)]
        );
        let json = serde_json::to_value(&model).expect("serialize");
        assert_eq!(
            json["icons"],
            serde_json::json!({
                "color": "original",
                "aliases": [
                    ["github", { "kind": "set", "ref": "simple-icons:github" }],
                    ["k8s", { "kind": "set", "ref": "simple-icons:kubernetes" }],
                    ["vm", { "kind": "path", "ref": "./azure/vm.svg", "color": "mono" }]
                ]
            })
        );
        // icons を書いていない文書の JSON には icons の欄が出ない (既存の出力の形を変えない)
        let plain = serde_json::to_value(built("# R\n", None)).expect("serialize");
        assert!(plain.get("icons").is_none());
    }

    // 空の値の誤りはスキーマ (minLength) とモデルの組み立ての両方で見つかる。知らせるのは 1 件だけ
    #[test]
    fn build_model_icons_empty_value_warns_once() {
        let source = concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    empty: \"\"\n",
            "    blank: { ref: \"\" }\n",
            "---\n",
            "# R\n",
        );
        let model = built(source, None);
        let found: Vec<(&str, &str, Option<&str>)> = model
            .diagnostics
            .iter()
            .map(|item| {
                (
                    item.code.as_str(),
                    item.message.as_str(),
                    item.hint.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            found,
            [
                (
                    "icon-invalid",
                    "markdag.icons.empty が空です",
                    Some(
                        "set:name の形 (simple-icons:github)、./images/x.svg のような SVG の相対パス、絵文字 1 文字のどれかを書きます"
                    )
                ),
                (
                    "icon-invalid",
                    "markdag.icons.blank.ref が空です",
                    Some(
                        "set:name の形 (simple-icons:github)、./images/x.svg のような SVG の相対パス、絵文字 1 文字のどれかを書きます"
                    )
                ),
            ]
        );
        assert_eq!(positions(&model, "icon-invalid"), [(4, 12, 2), (5, 19, 2)]);
    }

    // markdag.icons.color の空の値も、alias の空の値と同じく同じ位置に 1 件
    #[test]
    fn build_model_icons_empty_color_warns_once() {
        let source = concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    color: \"\"\n",
            "---\n",
            "# R\n",
        );
        let model = built(source, None);
        let found: Vec<(&str, &str)> = model
            .diagnostics
            .iter()
            .map(|item| (item.code.as_str(), item.message.as_str()))
            .collect();
        assert_eq!(found, [("icon-invalid", "markdag.icons.color が空です")]);
        assert_eq!(positions(&model, "icon-invalid"), [(4, 12, 2)]);
    }

    #[test]
    fn build_model_icon_marks_are_not_part_of_names_and_unknown_alias_warns() {
        let source = concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    github: simple-icons:github\n",
            "  relations:\n",
            "    depends:\n",
            "      - Push --> Deploy\n",
            "---\n",
            "# R\n",
            "## :github: Push\n",
            "## :k8s: Deploy\n",
            "## 通知は、:githb: Slack に\n",
        );
        let model = built(source, None);
        // 印を除いた名前で参照できる
        assert_eq!(model.relations.len(), 1);
        assert!(positions(&model, "ref-not-found").is_empty());
        let unknown: Vec<(&str, Option<&str>)> = model
            .diagnostics
            .iter()
            .filter(|item| item.code == "icon-unknown")
            .map(|item| (item.message.as_str(), item.hint.as_deref()))
            .collect();
        assert_eq!(
            unknown,
            [
                (
                    "「:k8s:」は markdag.icons にない alias です",
                    Some(
                        "markdag.icons に k8s を足すとロゴになります。文字として書くなら「\\:k8s:」と書きます"
                    )
                ),
                (
                    "「:githb:」は markdag.icons にない alias です",
                    Some(
                        "もしかして「:github:」ですか。定義しなければ、書いたとおりの文字で表示します"
                    )
                ),
            ]
        );
        assert_eq!(positions(&model, "icon-unknown"), [(11, 4, 5), (12, 8, 7)]);
        assert!(
            model
                .diagnostics
                .iter()
                .filter(|item| item.code == "icon-unknown")
                .all(|item| item.severity == Severity::Warning)
        );
    }

    #[test]
    fn build_model_icon_unknown_is_quiet_without_icons_or_with_unresolved_ref() {
        // icons を書いていない文書では :word: は文字で、知らせない
        let model = built("---\nmarkdag: {}\n---\n# R\n## :k8s: Deploy\n", None);
        assert!(positions(&model, "icon-unknown").is_empty());
        // $ref を読めていなければ、どの alias があったか分からないので知らせない (icons-unresolved だけ)
        let model = built(
            "---\nmarkdag:\n  icons:\n    $ref: ./team.yaml\n---\n# R\n## :k8s: Deploy\n",
            None,
        );
        let codes: Vec<&str> = model
            .diagnostics
            .iter()
            .map(|item| item.code.as_str())
            .collect();
        assert_eq!(codes, ["icons-unresolved"]);
        // 原文を渡さなければ本文を読み直さない
        let source = "---\nmarkdag:\n  icons: {}\n---\n# R\n## :k8s: Deploy\n";
        let parsed = crate::parse::parse_document(source);
        let model = build_model(
            &parsed.nodes,
            &parsed.frontmatter,
            None,
            &ModelOptions::default(),
        );
        assert!(positions(&model, "icon-unknown").is_empty());
        assert_eq!(parsed.nodes[1].ref_text, "Deploy");
    }

    #[test]
    fn build_model_tag_and_group_icons_are_carried_with_positions() {
        let source = concat!(
            "---\n",
            "markdag:\n",
            "  icons:\n",
            "    apple: simple-icons:apple\n",
            "    sentry: simple-icons:sentry\n",
            "  tags:\n",
            "    keys:\n",
            "      platform:\n",
            "        type: enum\n",
            "        values: [ios, android]\n",
            "        icons: { ios: apple, andriod: droid }\n",
            "      sentry:\n",
            "        type: boolean\n",
            "        icon: sentry\n",
            "      tool:\n",
            "        icons: { x: simple-icons:x }\n",
            "  groups:\n",
            "    aws:\n",
            "      icon: logos:aws\n",
            "    ops:\n",
            "      icon: sentry\n",
            "---\n",
            "# R\n",
            "## A #platform:ios #sentry %aws %ops %free\n",
        );
        let model = built(source, None);
        let found: Vec<(&str, &str)> = model
            .diagnostics
            .iter()
            .map(|item| (item.code.as_str(), item.message.as_str()))
            .collect();
        assert_eq!(
            found,
            [
                (
                    "icon-invalid",
                    "markdag.tags.keys.platform.icons の「andriod」は、このキーの values にない値です"
                ),
                (
                    "icon-unknown",
                    "markdag.tags.keys.platform.icons.andriod の「droid」は markdag.icons にない alias です"
                ),
                (
                    "icon-invalid",
                    "markdag.tags.keys.tool.icons.x の「simple-icons:x」は alias の名前として読めません"
                ),
            ]
        );
        // values にない値はキーの位置、表にない alias は値の位置
        assert_eq!(
            positions(&model, "icon-invalid"),
            [(11, 30, 7), (16, 21, 14)]
        );
        assert_eq!(positions(&model, "icon-unknown"), [(11, 39, 5)]);
        let json = serde_json::to_value(&model).expect("serialize");
        assert_eq!(
            json["tagKeys"][0]["icons"],
            serde_json::json!({ "ios": "apple", "andriod": "droid" })
        );
        assert_eq!(json["tagKeys"][1]["icon"], "sentry");
        assert!(json["tagKeys"][2].get("icons").is_none());
        let groups: Vec<(&str, Option<&str>)> = model
            .groups
            .iter()
            .map(|group| (group.id.as_str(), group.icon.as_deref()))
            .collect();
        assert_eq!(
            groups,
            [
                ("aws", Some("logos:aws")),
                ("ops", Some("sentry")),
                ("free", None)
            ]
        );
        assert!(json["groups"][2].get("icon").is_none());
    }

    #[test]
    fn build_model_tag_and_group_icons_unknown_without_icons_table() {
        // 対応は明示して書くものなので、markdag.icons がなくても表にない alias を知らせる。$ref を読めていなければ黙る
        let body = "  tags:\n    keys:\n      tool:\n        icons: { grafana: grafana }\n  groups:\n    aws:\n      icon: aws\n---\n# R\n";
        let model = built(&format!("---\nmarkdag:\n{body}"), None);
        assert_eq!(positions(&model, "icon-unknown").len(), 2);
        let model = built(
            &format!("---\nmarkdag:\n  icons:\n    $ref: ./team.yaml\n{body}"),
            None,
        );
        let codes: Vec<&str> = model
            .diagnostics
            .iter()
            .map(|item| item.code.as_str())
            .collect();
        assert_eq!(codes, ["icons-unresolved"]);
        assert_eq!(model.groups[0].icon.as_deref(), Some("aws"));
    }

    #[test]
    fn build_model_types_ref_points_at_original_index() {
        // 文字列でない項目を飛ばしても、types-unresolved は配列での元の添字の項目を指す (TODO の e)
        let source = "---\nmarkdag:\n  types:\n    $ref: [1, ./a.yaml, null, ./b.yaml]\n---\n# R\n";
        let model = built(source, None);
        assert_eq!(
            positions(&model, "types-unresolved"),
            vec![(4, 15, 8), (4, 31, 8)]
        );
        // ブロックの一覧でも同じ
        let source = "---\nmarkdag:\n  types:\n    $ref:\n      - 1\n      - ./a.yaml\n---\n# R\n";
        assert_eq!(
            positions(&built(source, None), "types-unresolved"),
            vec![(6, 9, 8)]
        );
    }

    #[test]
    fn build_model_readonly_groups_point_at_original_index() {
        // 文字列でない項目を飛ばしても、readonlyGroups の option-invalid は配列での元の添字の項目を指す (TODO の f)
        let source = "---\nmarkdag:\n  rules:\n    taskToggle:\n      readonlyGroups: [1, x, true, y]\n---\n# R\n\n- a %g\n";
        let model = built(source, None);
        let unknown: Vec<(u32, u32, u32)> = model
            .diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message.contains("どのノードにも付いていません"))
            .filter_map(|diagnostic| diagnostic.at.as_ref())
            .map(|at| (at.line, at.column, at.length))
            .collect();
        assert_eq!(unknown, vec![(5, 27, 1), (5, 36, 1)]);
    }

    #[test]
    fn build_model_hooks_and_dim_object() {
        let spec = HookSpec::from([
            (
                "./a.js".to_string(),
                HookSpecEntry::Module {
                    exports: vec![("beforeFold".to_string(), true), ("x".to_string(), false)],
                },
            ),
            ("./b.js".to_string(), HookSpecEntry::Invalid),
        ]);
        let model = assert_model(D4_SOURCE, Some(spec), D4_MODEL);
        let options: JsValue = serde_json::from_str(r#"{ "k": 1 }"#).expect("テストの JSON");
        assert_eq!(
            model.hooks,
            ModelHooks {
                declared: vec![DeclaredHook {
                    ref_text: "./a.js".to_string(),
                    exports: vec!["beforeFold".to_string()]
                }],
                options,
                rules: None,
            }
        );
    }

    #[test]
    fn build_model_without_markdown_and_with_non_record_frontmatter() {
        // 原文なしでは位置が付かない。frontmatter が写像でなければ markdag の指定はないものとして既定の値になる
        let nodes = tree();
        let model = build_model(
            &nodes,
            &JsValue::String("x".to_string()),
            None,
            &ModelOptions::default(),
        );
        assert_eq!(model.task_cycle, DEFAULT_TASK_CYCLE.to_vec());
        assert_eq!(model.legend, DEFAULT_LEGEND.to_vec());
        assert_eq!(model.legend_position, LegendPosition::TopRight);
        assert_eq!(model.tag_display, TagDisplayMode::Always);
        assert!(model.edge_highlight && model.group_highlight);
        assert_eq!(model.groups_of.len(), nodes.len());
        let frontmatter: JsValue =
            serde_json::from_str(r#"{ "markdag": { "relations": { "chain": ["$100 plan --> (注)x", "設計 --> Root"] } } }"#)
                .expect("テストの JSON");
        let model = build_model(&nodes, &frontmatter, None, &ModelOptions::default());
        assert_eq!(model.relations.len(), 1);
        assert_eq!(model.suppress_root_line, vec![10]);
        let cycle = model
            .diagnostics
            .iter()
            .find(|d| d.code == "cycle")
            .expect("閉路の診断");
        assert_eq!(cycle.message, "閉路になるので追加しません: 設計 --> Root");
        assert_eq!(cycle.at, None);
        // 空の refText (id 12) は #12 で名前を付ける。期待値は node の buildModel (同じ nodes、原文なし) で取った
        let frontmatter: JsValue = serde_json::from_str(
            r#"{ "markdag": { "relations": { "chain": ["Root --> Root/*"] } } }"#,
        )
        .expect("テストの JSON");
        let model = build_model(&nodes, &frontmatter, None, &ModelOptions::default());
        let targets: Vec<u32> = model
            .relations
            .iter()
            .map(|relation| relation.target)
            .collect();
        assert_eq!(targets, vec![3, 4, 6, 13]);
        let duplicates: Vec<&str> = model
            .diagnostics
            .iter()
            .filter(|d| d.code == "duplicate-edge")
            .map(|d| d.message.as_str())
            .collect();
        assert_eq!(
            duplicates,
            vec![
                "同じ線がすでにあります: Root --> テスト",
                "同じ線がすでにあります: Root --> A/B",
                "同じ線がすでにあります: Root --> (注)x",
                "同じ線がすでにあります: Root --> $100 plan",
                "同じ線がすでにあります: Root --> #12",
                "同じ線がすでにあります: Root --> Ca\u{301}fe  au\tlait",
                "同じ線がすでにあります: Root --> Caf\u{e9}",
            ]
        );
        assert_eq!(
            model.diagnostics.len(),
            8,
            "shape-mismatch 1 件と duplicate-edge 7 件"
        );
        assert_eq!(model.diagnostics[0].code, "shape-mismatch");
    }

    #[test]
    fn reaches_follows_successors_depth_first() {
        let successors: IndexMap<u32, Vec<u32>> =
            IndexMap::from([(1, vec![2, 3]), (2, vec![4]), (3, vec![]), (4, vec![1])]);
        assert!(reaches(&successors, 1, 4));
        assert!(reaches(&successors, 4, 3));
        assert!(reaches(&successors, 3, 3));
        assert!(!reaches(&successors, 3, 1));
        assert!(!reaches(&successors, 9, 1));
    }

    #[test]
    fn selector_error_display_is_message() {
        assert_eq!(err("ref-not-found", "文面", "x", None).to_string(), "文面");
    }

    // 期待値は旧実装の formatDiagnostics (dist/markdag.js) に同じ診断を渡した出力を写したもの
    #[test]
    fn format_diagnostics_matches_the_js_output() {
        let diagnostic =
            |severity, code: &str, message: &str, at: Option<(u32, u32)>, hint: Option<&str>| {
                Diagnostic {
                    severity,
                    code: code.to_string(),
                    message: message.to_string(),
                    at: at.map(|(line, column)| SourcePosition {
                        line,
                        column,
                        length: 4,
                    }),
                    hint: hint.map(str::to_string),
                }
            };
        let items = vec![
            diagnostic(
                Severity::Warning,
                "option-unknown",
                "markdag のキー「detail」は使えません",
                Some((10, 5)),
                Some("もしかして「details」"),
            ),
            diagnostic(
                Severity::Info,
                "not-extracted",
                "frontmatter に markdag のキーがない",
                None,
                None,
            ),
            // 空の hint は原文の `item.hint ?` で偽なので行を足さない
            diagnostic(
                Severity::Error,
                "ref-ambiguous",
                "「Test」",
                Some((6, 11)),
                Some(""),
            ),
            // hint の中の改行はそのまま (2 行目は下げない)
            diagnostic(Severity::Error, "cycle", "x", None, Some("行1\n行2")),
        ];
        assert_eq!(
            format_diagnostics(&items),
            "warning option-unknown 10:5 markdag のキー「detail」は使えません\n    もしかして「details」\ninfo not-extracted frontmatter に markdag のキーがない\nerror ref-ambiguous 6:11 「Test」\nerror cycle x\n    行1\n行2"
        );
        assert_eq!(format_diagnostics(&[]), "");
    }

    // ---- GUI 編集の設定 (markdag.editor) の読み取り ----
    // 値は境界に出る JSON の形 (包みが読む欄の名前と値) で比べる

    // markdag.editor の下に lines を字下げして書いた文書
    fn editor_source(lines: &[&str]) -> String {
        let mut source = String::from("---\nmarkdag:\n    editor:\n");
        for line in lines {
            source.push_str("        ");
            source.push_str(line);
            source.push('\n');
        }
        source.push_str("---\n\n# root\n\n## A\n");
        source
    }

    fn editor_built(source: &str) -> GraphModel {
        let parsed = crate::parse::parse_document(source);
        build_model(
            &parsed.nodes,
            &parsed.frontmatter,
            Some(source),
            &ModelOptions::default(),
        )
    }

    fn editor_json(editor: &crate::types::EditorSettings) -> serde_json::Value {
        serde_json::to_value(editor).expect("EditorSettings は JSON に書ける")
    }

    // build_model の JSON の editor の欄 (欄がなければ None)
    fn editor_field(model: &GraphModel) -> Option<serde_json::Value> {
        serde_json::to_value(model)
            .expect("GraphModel は JSON に書ける")
            .get("editor")
            .cloned()
    }

    fn editor_expected(
        mode: &str,
        start: &str,
        display: bool,
        position: &str,
    ) -> serde_json::Value {
        serde_json::json!({
            "mode": mode,
            "default": start,
            "segment": { "display": display, "position": position }
        })
    }

    fn editor_codes(model: &GraphModel) -> Vec<&str> {
        model
            .diagnostics
            .iter()
            .map(|item| item.code.as_str())
            .collect()
    }

    #[test]
    fn build_model_editor_defaults_when_not_written() {
        let defaults = crate::types::EditorSettings::default();
        assert_eq!(
            editor_json(&defaults),
            editor_expected("view", "view", true, "top-left")
        );
        assert!(defaults.is_default());
        for source in [
            "# root\n\n## A\n",
            "---\ntitle: x\n---\n\n# root\n",
            "---\nmarkdag:\n---\n\n# root\n",
            "---\nmarkdag:\n    legend:\n        position: bottom-left\n---\n\n# root\n",
        ] {
            let model = editor_built(source);
            assert_eq!(model.editor, defaults, "{source}");
            assert_eq!(editor_field(&model), None, "{source}");
        }
        // frontmatter が写像でなければ markdag の指定はないものとして既定
        let nodes = tree();
        let model = build_model(
            &nodes,
            &JsValue::String("x".to_string()),
            None,
            &ModelOptions::default(),
        );
        assert_eq!(model.editor, defaults);
    }

    #[test]
    fn build_model_editor_reads_each_value() {
        for mode in ["view", "edit", "switch"] {
            let model = editor_built(&editor_source(&[format!("mode: {mode}").as_str()]));
            assert_eq!(model.diagnostics, Vec::new(), "mode: {mode}");
            assert_eq!(
                editor_json(&model.editor),
                editor_expected(mode, "view", true, "top-left"),
                "mode: {mode}"
            );
        }
        for start in ["view", "edit"] {
            let model = editor_built(&editor_source(&[
                "mode: switch",
                format!("default: {start}").as_str(),
            ]));
            assert_eq!(model.diagnostics, Vec::new(), "default: {start}");
            assert_eq!(
                editor_json(&model.editor),
                editor_expected("switch", start, true, "top-left"),
                "default: {start}"
            );
        }
        for display in [true, false] {
            let model = editor_built(&editor_source(&[
                "mode: switch",
                "segment:",
                format!("    display: {display}").as_str(),
            ]));
            assert_eq!(model.diagnostics, Vec::new(), "display: {display}");
            assert_eq!(
                editor_json(&model.editor),
                editor_expected("switch", "view", display, "top-left"),
                "display: {display}"
            );
        }
        for position in [
            "top-right",
            "top-left",
            "bottom-right",
            "bottom-left",
            "top-center",
            "bottom-center",
        ] {
            let model = editor_built(&editor_source(&[
                "mode: switch",
                "segment:",
                format!("    position: {position}").as_str(),
            ]));
            assert_eq!(model.diagnostics, Vec::new(), "position: {position}");
            assert_eq!(
                editor_json(&model.editor),
                editor_expected("switch", "view", true, position),
                "position: {position}"
            );
        }
        let model = editor_built(&editor_source(&[
            "mode: switch",
            "default: edit",
            "segment:",
            "    display: false",
            "    position: bottom-center",
        ]));
        assert_eq!(model.diagnostics, Vec::new());
        assert_eq!(
            editor_json(&model.editor),
            editor_expected("switch", "edit", false, "bottom-center")
        );
        assert!(!model.editor.is_default());
    }

    // (editor の下の行, 読んだ値 (mode, default, display, position), 診断の code)
    type EditorCase = (
        &'static [&'static str],
        (&'static str, &'static str, bool, &'static str),
        &'static [&'static str],
    );

    #[test]
    fn build_model_editor_unusable_values_fall_back_to_default() {
        // 使えない欄だけを既定にし、ほかの欄は読む
        let cases: &[EditorCase] = &[
            (
                &["mode: other"],
                ("view", "view", true, "top-left"),
                &["option-invalid"],
            ),
            (
                &["mode: 1"],
                ("view", "view", true, "top-left"),
                &["option-invalid"],
            ),
            (
                &["mode: switch", "default: switch"],
                ("switch", "view", true, "top-left"),
                &["option-invalid"],
            ),
            (
                &[
                    "mode: switch",
                    "default: edit",
                    "segment:",
                    "    display: \"yes\"",
                    "    position: middle",
                ],
                ("switch", "edit", true, "top-left"),
                &["option-invalid", "option-invalid"],
            ),
            (
                &[
                    "mode: switch",
                    "segment:",
                    "    display: false",
                    "    position: center",
                ],
                ("switch", "view", false, "top-left"),
                &["option-invalid"],
            ),
            (
                &["mode: edit", "segment: true"],
                ("edit", "view", true, "top-left"),
                &["option-invalid"],
            ),
            (
                &["mode: edit", "color: red"],
                ("edit", "view", true, "top-left"),
                &["option-unknown"],
            ),
        ];
        for (lines, (mode, start, display, position), wanted) in cases {
            let source = editor_source(lines);
            let model = editor_built(&source);
            assert_eq!(
                editor_json(&model.editor),
                editor_expected(mode, start, *display, position),
                "{source}"
            );
            assert_eq!(editor_codes(&model), *wanted, "{source}");
        }
        // editor に値を直接書いた文書と、markdag の直下に書いた mode は読まない
        for (source, wanted) in [
            (
                "---\nmarkdag:\n    editor: edit\n---\n\n# root\n",
                "option-invalid",
            ),
            (
                "---\nmarkdag:\n    mode: edit\n---\n\n# root\n",
                "option-misplaced",
            ),
        ] {
            let model = editor_built(source);
            assert_eq!(
                model.editor,
                crate::types::EditorSettings::default(),
                "{source}"
            );
            assert_eq!(editor_field(&model), None, "{source}");
            assert_eq!(editor_codes(&model), [wanted], "{source}");
        }
    }

    #[test]
    fn build_model_editor_json_field_only_when_written() {
        // 書かない文書では欄ごと省く (審判の期待値を変えない)。省いた JSON を読み戻すと既定
        let plain = editor_built("# root\n\n## A\n");
        let written = serde_json::to_value(&plain).expect("GraphModel は JSON に書ける");
        assert_eq!(written.get("editor"), None);
        let back: GraphModel =
            serde_json::from_value(written).expect("editor のない JSON を GraphModel に読める");
        assert_eq!(back.editor, crate::types::EditorSettings::default());
        // 既定でない値を書いた文書では、埋めた既定を含めて欄が出る
        let model = editor_built(&editor_source(&["mode: switch"]));
        assert_eq!(
            editor_field(&model),
            Some(editor_expected("switch", "view", true, "top-left"))
        );
        let model = editor_built(&editor_source(&["segment:", "    position: bottom-right"]));
        assert_eq!(
            editor_field(&model),
            Some(editor_expected("view", "view", true, "bottom-right"))
        );
        let back: GraphModel = serde_json::from_value(
            serde_json::to_value(&model).expect("GraphModel は JSON に書ける"),
        )
        .expect("editor のある JSON を GraphModel に読める");
        assert_eq!(back.editor, model.editor);
    }
}

// PORT STATUS: confidence=high todos=0
