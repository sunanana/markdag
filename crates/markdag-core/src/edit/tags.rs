// 原文なし。
// タグの書き換え。付ける (setTag)、外す (removeTag)、一覧での付け外し (toggleTag) は、選んだノードの 1 行目の末尾の印の並びを書き換える。
// 新しいタグは印の並びの末尾に空白 1 つで足し、同じキーのタグはその位置で書き換える (ほかの %、#、$ の印と間の空白は残す)。
// 1 行に同じキーのタグが 2 つあれば、最初のものだけを扱う。キーは改行を空白にして前後の空白と先頭の # を 1 つ外し、空になるキーだけを断る。
// 値は改行を空白にして前後の空白を外す (空の値を渡せば値のないタグ)。タグは本文に書く形 (format_tag) で書く: キーは文字、数字、_、- の外の字を
// 含むか数字だけなら、値は空白、`,`、`"`、`\` のどれかを含むか空なら "…" で囲み、囲みの中の " と \ を逃がす。
// 編集のパネルは、図にあるタグの値を解析の結果のまま渡せる (setTag の replace、removeTag の tag、toggleTag の exact)。このときは渡した値だけを
// 書き換え、同じタグのほかの値と、`[表示](URL)` と書いた値の字は変えない。replace と tag は、同じキーの 2 つ目のタグからも値を探す。
// tag を渡した removeTag は、その値を持つノードの行だけを書き換える (選んだほかのノードは、印を書けるかも見ない)。
// toggleTag は、選んだノードの全部にそのキー (値を渡せばその値) があれば外し、なければ持たないノードに足す。複数の値を持てるキー
// (定義がないか multiple: true) には `,` で値を足し、持てないキーは値を置き換える。
// 印を読まない見出し (下線の見出しと行頭に空白のある見出し) は、ATX の見出しに書き直してから書く (外すときは書き直さない)。
// 中の項目と行を分け合う外側の項目は、自分だけの行に分けてから書く。
// 印を書けないノード (行のないルート、表とコードと画像、書き直すと名前が変わる見出し) を含めば全体を断る。markdag キーのない文書では、
// タグを書くときだけ markdag: を足す (印が読まれていないのでタグはなく、外す操作は何も変えない)。
// 書いたあとの原文を解析し直し、選んだノードのタグがねらいのキーと値の並びに読まれ、本文の形と、ほかのノードの印が変わらないことを確かめる
use std::collections::{HashMap, HashSet};

use super::blocks::{ParsedSource, display_name, model_of, start_line};
use super::first_line::close_gaps;
use super::frontmatter::Marking;
use super::headings::with_markable_lines;
use super::lines::LinePlan;
use super::marked_line::{MarkedLine, TagValue};
use super::names::normalize_label;
use super::verify::{Expectation, LineMap, keeps_structure, same_tags, target_of};
use super::{STALE_NODE, STRUCTURE_CHANGED, refused, unchanged};
use crate::model::util::JS_WHITESPACE;
use crate::parse::quoted_content;
use crate::types::{
    EditReasonCode, EditSelection, EditSourceResult, GraphModel, NodeKind, NodeTag, NodeTarget,
    OutlineNode, TagRef,
};

/// 付けるタグ
#[derive(Clone, Copy)]
pub(super) struct WantedTag<'o> {
    pub(super) key: &'o str,
    pub(super) value: Option<&'o str>,
    pub(super) replace_key: Option<&'o str>,
    pub(super) replace: Option<&'o TagRef>,
    pub(super) input: bool,
}

/// 一覧で押したタグ
#[derive(Clone, Copy)]
pub(super) struct PressedTag<'o> {
    pub(super) key: &'o str,
    pub(super) value: Option<&'o str>,
    pub(super) exact: bool,
    pub(super) written: Option<&'o str>,
}

/// 選んだノードにタグを付ける。同じキーのタグはその位置で書き換える。replace_key (キーを変える編集のもとのキー) があれば、
/// そのタグの位置に新しいタグを書き (新しいキーのタグがもうあれば、そちらを書き換えてもとのキーのタグを外す)。
/// replace (直す前の値) があれば、その値だけを直し、ほかの値は残す。選ぶのは同じノード
pub(super) fn set_tag(
    source: &str,
    targets: &[NodeTarget],
    wanted: &WantedTag<'_>,
) -> EditSourceResult {
    let (before, nodes) = match selected(source, targets) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    let read_value = || {
        tag_value(wanted.value).map(|value| match wanted.input {
            true => typed_value(value),
            false => TagValue::text(value),
        })
    };
    let tag_ref = |key: &str, value: Option<&TagValue>| TagRef {
        key: key.to_string(),
        value: value.map(|value| value.text.clone()),
        written: value.and_then(|value| value.written().map(str::to_string)),
    };
    if let Some(old) = wanted.replace {
        if let Err(result) = markable(&before, &nodes, false) {
            return result;
        }
        let lacks = |node: &&OutlineNode| found_value(&before, node, old).is_none();
        if let Some(node) = nodes.iter().find(lacks) {
            return refused(
                EditReasonCode::TagNotFound,
                &format!(
                    "「{}」に直す前のタグが見つからないので、書き換えません",
                    display_name(node)
                ),
            );
        }
        let key = if wanted.key == old.key {
            Some(old.key.clone())
        } else {
            tag_key(wanted.key)
        };
        let Some(key) = key else {
            return key_invalid();
        };
        // 欄の字が、直す前の値を書いた字のままなら、整えずにそのリンクを使う (URL の中の行の区切りを空白にすると、リンクに読めなくなる)
        let is_untouched =
            wanted.input && old.written.is_some() && wanted.value == old.written.as_deref();
        let value = if is_untouched {
            let mut found = nodes.iter().map(|node| found_value(&before, node, old));
            found.next().flatten().flatten()
        } else {
            read_value()
        };
        // 書いた値か、キーだけが残ったノードがあるか
        let mut stays = value.is_some();
        let result = rewrite_marks(source, &before, &nodes, true, |line, model| {
            replace_value(line, model, old, &key, value.as_ref());
            stays |= line.is_bare(&key);
        });
        return with_tag(result, stays.then(|| tag_ref(&key, value.as_ref())));
    }
    // 印を読まない見出しは、ATX の見出しに書き直した原文で付ける
    let chosen: Vec<&OutlineNode> = nodes.iter().collect();
    if let Some(result) = with_markable_lines(source, &before, &chosen, |text| {
        set_tag(text, targets, wanted)
    }) {
        return result;
    }
    let Some(key) = tag_key(wanted.key) else {
        return key_invalid();
    };
    let replaced = match wanted.replace_key {
        None => None,
        Some(raw) => match tag_key(raw) {
            Some(old) if old == key => None,
            Some(old) => Some(old),
            None => return key_invalid(),
        },
    };
    if let Err(result) = markable(&before, &nodes, true) {
        return result;
    }
    let value = read_value();
    // 値を渡さないときは、同じキーの値がほかの所に残ると、値のないタグはノードに付いていない
    let mut stays = value.is_some();
    let result = rewrite_marks(source, &before, &nodes, true, |line, _| {
        let values: Vec<TagValue> = value.iter().cloned().collect();
        let old = replaced.as_deref().and_then(|old| line.find(old));
        match (line.find(&key), old) {
            (Some(at), old) => {
                line.replace(at, &key, values);
                if let Some(old) = old {
                    line.remove(old);
                }
            }
            (None, Some(old)) => line.replace(old, &key, values),
            (None, None) => line.append(&key, values),
        }
        stays |= line.is_bare(&key);
    });
    let tells = wanted.input && stays;
    with_tag(result, tells.then(|| tag_ref(&key, value.as_ref())))
}

// 行の old の値を、key のタグの value に直す。old のタグのほかの値と、key のタグにもうある値は残す
fn replace_value(
    line: &mut MarkedLine,
    model: &GraphModel,
    old: &TagRef,
    key: &str,
    value: Option<&TagValue>,
) {
    let Some((at, index)) = line.find_value(old) else {
        return;
    };
    let mut values = line.values(at);
    let taken = index.map(|index| values.remove(index));
    let is_known = |values: &[TagValue]| {
        value.is_some_and(|value| values.iter().any(|known| known.is_same(value)))
    };
    if key != old.key {
        let next = if values.is_empty() { at } else { at + 1 };
        let is_new = line.find(key).is_none();
        if !is_new && let Some(value) = value {
            add_value(line, model, key, value);
        }
        match (is_new, values.is_empty()) {
            (true, true) => line.replace(at, key, value.into_iter().cloned().collect()),
            (true, false) => {
                line.replace(at, &old.key, values);
                line.insert(next, key, value.into_iter().cloned().collect());
            }
            (false, _) => line.keep_values(at, &old.key, values),
        }
        return;
    }
    match (index, taken, value) {
        // リンクの付いた値を、同じリンクに決めた
        (_, Some(taken), Some(value)) if taken.has_link() && taken.is_same(value) => {}
        // 替えた結果と同じ値が、このタグか、同じキーのほかのタグにもうある
        (_, taken, Some(value))
            if (taken.as_ref()).is_none_or(|taken| !taken.is_same(value))
                && (is_known(&values)
                    || (line.places(key).into_iter())
                        .any(|other| other != at && is_known(&line.values(other)))) =>
        {
            line.keep_values(at, key, values);
        }
        (index, _, Some(value)) => {
            values.insert(index.unwrap_or(0), value.clone());
            line.replace(at, key, values);
        }
        (Some(_), Some(taken), None) => {
            let places = line.places(key);
            let count: usize = places.iter().map(|at| line.values(*at).len()).sum();
            if count == 1 {
                line.replace(at, key, Vec::new());
            } else if !taken.text.is_empty() {
                line.keep_values(at, key, values);
            }
        }
        (_, _, None) => line.replace(at, key, Vec::new()),
    }
}

// key のタグ (もうある) に value を足す。同じ値がもうあれば足さず、値を 1 つしか持てないキーなら替える
fn add_value(line: &mut MarkedLine, model: &GraphModel, key: &str, value: &TagValue) {
    let places = line.places(key);
    let has = |at: &usize| {
        let values = line.values(*at);
        let mut values = values.iter();
        values.any(|known| known.is_same(value))
    };
    let Some(&at) = places.first().filter(|_| !places.iter().any(has)) else {
        return;
    };
    let mut values = line.values(at);
    if !takes_many(model, key) {
        values.clear();
    }
    values.push(value.clone());
    line.replace(at, key, values);
}

// 書き換えたなら、いまノードに付いている値を添える
fn with_tag(mut result: EditSourceResult, found: Option<TagRef>) -> EditSourceResult {
    if let EditSourceResult::Edited { tag, .. } = &mut result {
        *tag = found.map(Box::new);
    }
    result
}

/// 選んだノードからそのキーのタグを外す (値ごと)。どのノードにもそのキーがなければ変えない。選ぶのは同じノード
pub(super) fn remove_tag(source: &str, targets: &[NodeTarget], key: &str) -> EditSourceResult {
    // 空のキーのタグはないので、確かめずに探す (見つからなければ変えない)
    let key = trimmed_key(key);
    let key = key.as_str();
    let (before, nodes) = match selected(source, targets) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    if !nodes.iter().any(|node| has_key(node, key)) {
        return nothing_to_remove("選んだノードにそのキーのタグがないので、外すものがありません");
    }
    remove_marks(source, &before, &nodes, &nodes, |line| {
        if let Some(at) = line.find(key) {
            line.remove(at);
        }
    })
}

/// 選んだノードから、その値だけを全部外す。値が残らないタグはタグごと外し、そのキーの値が 1 つも残らなければ、値のないタグも外す。
/// 書き換えるのはその値を持つノードだけで、どのノードにもなければ変えない。選ぶのは同じノード
pub(super) fn remove_value(source: &str, targets: &[NodeTarget], tag: &TagRef) -> EditSourceResult {
    let (before, nodes) = match selected(source, targets) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    let holders: Vec<OutlineNode> = (nodes.iter())
        .filter(|node| found_value(&before, node, tag).is_some())
        .cloned()
        .collect();
    if holders.is_empty() {
        // キーのタグはあることがある
        return nothing_to_remove("選んだノードに、指した値のタグがないので、外すものがありません");
    }
    let is_removed = |value: &TagValue| {
        let text = tag.value.as_deref();
        text.is_some_and(|text| value.is(text, tag.written.as_deref()))
    };
    remove_marks(source, &before, &holders, &nodes, |line| {
        let mut rows: Vec<(usize, usize, Vec<TagValue>)> = (line.places(&tag.key).into_iter())
            .map(|at| (at, line.values(at)))
            .map(|(at, mut values)| {
                let count = values.len();
                values.retain(|value| !is_removed(value));
                (at, count, values)
            })
            .collect();
        let takes_bare = rows.iter().all(|(_, _, values)| values.is_empty());
        rows.retain(|(_, count, values)| match count {
            0 => takes_bare,
            count => values.len() < *count,
        });
        // 外すと後ろの位置がずれるので、後ろから
        for (at, _, values) in rows.into_iter().rev() {
            line.keep_values(at, &tag.key, values);
        }
    })
}

fn nothing_to_remove(message: &str) -> EditSourceResult {
    unchanged(EditReasonCode::NothingToChange, message)
}

// nodes から remove でタグを外す。書き換えたあとに選ぶのは chosen
fn remove_marks(
    source: &str,
    before: &ParsedSource<'_>,
    nodes: &[OutlineNode],
    chosen: &[OutlineNode],
    remove: impl Fn(&mut MarkedLine),
) -> EditSourceResult {
    // 外すときは印を書かないので、印を読まない見出し (外すタグを持たない) は書き直さずにそのまま残す
    if let Err(result) = markable(before, nodes, false) {
        return result;
    }
    rewrite_lines(source, before, nodes, chosen, false, |line, _| remove(line))
}

/// 一覧での付け外し: 選んだノードの全部にそのキー (value があればその値) があれば外し (値がほかにもあればその値だけ)、
/// そうでなければ持たないノードに足す。付いているかと外す値は、表示の文字で見る。選ぶのは同じノード
pub(super) fn toggle_tag(
    source: &str,
    targets: &[NodeTarget],
    pressed: &PressedTag<'_>,
) -> EditSourceResult {
    let (before, nodes) = match selected(source, targets) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    // 印を読まない見出しは、ATX の見出しに書き直した原文で付け外す (そういう見出しはタグを持たないので、いつも足す側になる)
    let chosen: Vec<&OutlineNode> = nodes.iter().collect();
    if let Some(result) = with_markable_lines(source, &before, &chosen, |text| {
        toggle_tag(text, targets, pressed)
    }) {
        return result;
    }
    let (key, value) = if pressed.exact {
        let key = Some(pressed.key.to_string()).filter(|key| !key.is_empty());
        (key, pressed.value.map(str::to_string))
    } else {
        (tag_key(pressed.key), tag_value(pressed.value))
    };
    let Some(key) = key else {
        return key_invalid();
    };
    if let Err(result) = markable(&before, &nodes, true) {
        return result;
    }
    // 付いているかは、今の図 (書き換える前の原文の解析) で見る。markdag キーのない文書はタグを持たないので、いつも足す
    let has = |tags: &[NodeTag]| {
        tags.iter().filter(|tag| tag.key == key).any(|tag| {
            value
                .as_ref()
                .is_none_or(|value| tag.values.contains(value))
        })
    };
    if nodes.iter().all(|node| has(&node.tags)) {
        return rewrite_marks(source, &before, &nodes, false, |line, _| {
            let Some(at) = line.find(&key) else {
                return;
            };
            let Some(value) = &value else {
                line.remove(at);
                return;
            };
            let mut values = line.values(at);
            values.retain(|item| item.text != *value);
            line.keep_values(at, &key, values);
        });
    }
    let added = value.as_ref().map(|value| {
        let written = pressed.written.and_then(TagValue::link);
        written
            .filter(|link| link.text == *value)
            .unwrap_or_else(|| TagValue::text(value.clone()))
    });
    rewrite_marks(source, &before, &nodes, true, |line, model| {
        if has(&line.tags()) {
            return;
        }
        let Some(at) = line.find(&key) else {
            line.append(&key, added.iter().cloned().collect());
            return;
        };
        // 値のないタグを渡したときは、キーがあれば付いている (上で返っている)
        let Some(added) = &added else {
            return;
        };
        let mut values = line.values(at);
        if !takes_many(model, &key) {
            values.clear();
        }
        values.push(added.clone());
        line.replace(at, &key, values);
    })
}

/// 指したノード (文書の順、重ねて指したものは 1 つ) と書き換える前の原文の解析。古い NodeTarget なら断り、
/// ノードがなければ変えない
pub(super) fn selected<'s>(
    source: &'s str,
    targets: &[NodeTarget],
) -> Result<(ParsedSource<'s>, Vec<OutlineNode>), EditSourceResult> {
    let before = ParsedSource::read(source);
    let mut nodes: Vec<OutlineNode> = Vec::with_capacity(targets.len());
    let mut seen: HashSet<u32> = HashSet::with_capacity(targets.len());
    for target in targets {
        let Some(node) = before.find(target) else {
            return Err(refused(EditReasonCode::StaleNode, STALE_NODE));
        };
        if seen.insert(node.id) {
            nodes.push(node.clone());
        }
    }
    if nodes.is_empty() {
        return Err(unchanged(
            EditReasonCode::NothingToChange,
            "ノードを選んでいないので、書き換えるものがありません",
        ));
    }
    nodes.sort_by_key(|node| node.id);
    Ok((before, nodes))
}

// キーの改行を空白にして前後の空白を外し、先頭の # を 1 つ外したもの
fn trimmed_key(raw: &str) -> String {
    let key = normalize_label(raw);
    key.strip_prefix('#').unwrap_or(&key).to_string()
}

// 書けるキー: 前後の空白と先頭の # を外して空でないもの。タグのキーに読めない字を含むキーと数字だけのキーは、format_tag が囲んで書く
fn tag_key(raw: &str) -> Option<String> {
    Some(trimmed_key(raw)).filter(|key| !key.is_empty())
}

// 値: 改行 (5 種類) を空白 1 つにし、前後の空白を外す。空なら値のないタグ
fn tag_value(value: Option<&str>) -> Option<String> {
    value.map(normalize_label).filter(|value| !value.is_empty())
}

// 欄に打った字の値: 全部が `[表示](URL)` の形なら、そのリンク。全部が 1 つの "…" で、中がリンクに見える字なら、中の文字。ほかは打った文字
fn typed_value(typed: String) -> TagValue {
    if let Some(link) = TagValue::link(&typed) {
        return link;
    }
    match quoted_content(&typed).filter(|content| looks_like_link(content)) {
        Some(content) => TagValue::text(content),
        None => TagValue::text(typed),
    }
}

// リンクに見えて、欄には " で囲んで出す字か。先頭の "、\、空白を除くと [ で始まり、]( を含む (リンクとして読めるかは見ない)
fn looks_like_link(text: &str) -> bool {
    let start = text.trim_start_matches(|c| matches!(c, '"' | '\\') || JS_WHITESPACE.contains(&c));
    start.starts_with('[') && text.contains("](")
}

fn has_key(node: &OutlineNode, key: &str) -> bool {
    node.tags.iter().any(|tag| tag.key == key)
}

// ノードの 1 行目にある、その値 (値のないタグなら内側が None)。なければ外側が None
fn found_value(
    read: &ParsedSource<'_>,
    node: &OutlineNode,
    tag: &TagRef,
) -> Option<Option<TagValue>> {
    if !has_key(node, &tag.key) {
        return None;
    }
    let first = read.first_line(node)?;
    let line = read.lines.get(first.index as usize)?;
    let line = MarkedLine::read(line, read.parsed.extracted);
    let (at, index) = line.find_value(tag)?;
    Some(index.map(|index| line.values(at).swap_remove(index)))
}

// 複数の値を持てるキーか (markdag.tags.keys に定義がないか、multiple: true)
fn takes_many(model: &GraphModel, key: &str) -> bool {
    model
        .tag_keys
        .iter()
        .find(|definition| definition.key == key)
        .is_none_or(|definition| definition.multiple)
}

// 1 行目に印を書けるか。書けないノードがあれば、文書の順で最初のものの名前を入れて断る。
// writes が偽 (印を外すだけ) なら、印を読まない見出しは断らない (その行は変えない)
fn markable(
    read: &ParsedSource<'_>,
    nodes: &[OutlineNode],
    writes: bool,
) -> Result<(), EditSourceResult> {
    for node in nodes {
        let name = display_name(node);
        match read.kind_of(node) {
            NodeKind::Block => {
                return Err(refused(
                    EditReasonCode::BlockNode,
                    &format!(
                        "表、コード、画像のノード ({name}) は印を書く行を持たないので、タグを書けません"
                    ),
                ));
            }
            NodeKind::Root => {
                return Err(refused(
                    EditReasonCode::NoSourceLine,
                    &format!(
                        "「{name}」は原文に印を書く行を持たない (行のないルート) ので、タグを書けません"
                    ),
                ));
            }
            NodeKind::Heading | NodeKind::Item => {
                if writes && !read.first_line(node).is_some_and(|first| first.can_mark) {
                    return Err(refused(
                        EditReasonCode::MarkerLine,
                        &format!(
                            "「{name}」は本文が 2 行以上の下線の見出しで、印を書ける 1 行の見出しにすると名前が変わるので、タグを書けません"
                        ),
                    ));
                }
            }
        }
    }
    Ok(())
}

// 選んだノードの 1 行目の印の並びを change で書き換え、確かめた結果。選ぶのは同じノード
fn rewrite_marks(
    source: &str,
    before: &ParsedSource<'_>,
    nodes: &[OutlineNode],
    adds_markdag: bool,
    change: impl FnMut(&mut MarkedLine, &GraphModel),
) -> EditSourceResult {
    rewrite_lines(source, before, nodes, nodes, adds_markdag, change)
}

// nodes の 1 行目の印の並びを change で書き換え、確かめた結果。書き換えたあとに選ぶのは chosen。adds_markdag なら、markdag キーのない
// 文書に markdag: を足してから書く (frontmatter がなければ作る)。どの行も変わらず markdag: も足さなければ変えない
fn rewrite_lines(
    source: &str,
    before: &ParsedSource<'_>,
    nodes: &[OutlineNode],
    chosen: &[OutlineNode],
    adds_markdag: bool,
    mut change: impl FnMut(&mut MarkedLine, &GraphModel),
) -> EditSourceResult {
    let marking = if adds_markdag && !before.parsed.extracted {
        let nodes: Vec<&OutlineNode> = nodes.iter().collect();
        match Marking::of(source, before, &nodes) {
            Ok(marking) => Some(marking),
            Err(result) => return result,
        }
    } else {
        None
    };
    let marked_text = marking
        .as_ref()
        .map_or(source, |marking| marking.text.as_str());
    let marked = ParsedSource::read(marked_text);
    let ids_of = |nodes: &[OutlineNode]| match &marking {
        Some(marking) => {
            let nodes: Vec<&OutlineNode> = nodes.iter().collect();
            marking.ids(before, &marked, &nodes)
        }
        None => Some(nodes.iter().map(|node| node.id).collect()),
    };
    let (Some(ids), Some(chosen)) = (ids_of(nodes), ids_of(chosen)) else {
        return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
    };
    let model = model_of(&marked);
    let mut plan = LinePlan::new(&marked.lines);
    let mut aims: Vec<(u32, Vec<NodeTag>)> = Vec::with_capacity(ids.len());
    let mut rewritten: Vec<u32> = Vec::with_capacity(ids.len());
    for id in &ids {
        let found = marked.node(*id).and_then(|node| {
            let first = marked.first_line(node)?;
            let text = plan.line(first.index as usize)?;
            Some((node, first, text))
        });
        let Some((node, first, text)) = found else {
            return refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED);
        };
        let kept = marked.with_box_as_text(node, text);
        let mut line = MarkedLine::read(kept.as_deref().unwrap_or(text), marked.parsed.extracted);
        change(&mut line, &model);
        line.guard_texts();
        aims.push((*id, line.tags()));
        plan.rewrite(first.index as usize, line.text(&first));
        rewritten.push(first.index);
    }
    close_gaps(&marked, &mut plan, rewritten);
    if marking.is_none() && plan.splices().is_empty() {
        return unchanged(
            EditReasonCode::NothingToChange,
            "書くタグが今と同じなので、変えるところがありません",
        );
    }
    let selected = match verified(&marked, &plan, &aims, &chosen) {
        Ok(selected) => selected,
        Err(result) => return result,
    };
    EditSourceResult::Edited {
        splices: marking.as_ref().map_or_else(
            || plan.splices(),
            |marking| marking.plan.then(&plan).splices(),
        ),
        select: EditSelection::Nodes { nodes: selected },
        rename: None,
        notes: marking
            .as_ref()
            .map_or_else(Vec::new, |marking| marking.notes(before)),
        tag: None,
    }
}

// 書き換えたあとの原文を解析し直し、選んだノードのタグがねらいのキーと値の並びに読まれ、本文の形 (ノードの数、親子、名前、種類) と、
// ほかのノードのタグと、全部のノードのグループ、$id、タスクの状態が変わらないか。印がなくなって図に出なくなった見出しは、
// 代わりのノードを選ぶ。通れば、chosen のノード (chosen の順) を指すもの
fn verified(
    before: &ParsedSource<'_>,
    plan: &LinePlan<'_>,
    aims: &[(u32, Vec<NodeTag>)],
    chosen: &[u32],
) -> Result<Vec<NodeTarget>, EditSourceResult> {
    let text = plan.text();
    let after = ParsedSource::read(&text);
    let splices = plan.splices();
    let lines = LineMap::new(&splices);
    // 1 行目の字を書き換えるだけなので、形が変わらなければ、同じノードが、書き換えた行から始まる
    for (id, aim) in aims {
        let found = before.node(*id).and_then(|old| {
            let line = lines.get(start_line(old)?)?;
            let new = after.node_at(line, before.order_of(old));
            Some((old, new))
        });
        match found {
            Some((_, None)) if aim.is_empty() => {}
            Some((_, Some(new))) if same_tags(&new.tags, aim) => {}
            Some((old, Some(_))) => {
                return Err(refused(
                    EditReasonCode::StructureChanged,
                    &format!(
                        "「{}」に書いたタグが、書いたとおりのキーと値に読まれないので、書き換えません",
                        display_name(old)
                    ),
                ));
            }
            _ => return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED)),
        }
    }
    let expectation = Expectation {
        removes_marks: aims.iter().any(|(_, aim)| aim.is_empty()),
        marked: aims.iter().map(|(id, _)| *id).collect(),
        ..Expectation::default()
    };
    let Some(correspondence) = keeps_structure(before, &after, &splices, &expectation) else {
        return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
    };
    let aim_of: HashMap<u32, &Vec<NodeTag>> = aims.iter().map(|(id, aim)| (*id, aim)).collect();
    for old in &before.parsed.nodes {
        let Some(new) = correspondence
            .new_id(old.id)
            .and_then(|new_id| after.node(new_id))
        else {
            if aim_of.get(&old.id).is_some_and(|aim| aim.is_empty()) {
                continue;
            }
            return Err(refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED));
        };
        let expected = aim_of.get(&old.id).map_or(&old.tags, |aim| *aim);
        let same_marks = same_tags(&new.tags, expected)
            && new.groups == old.groups
            && new.ref_id == old.ref_id
            && new.task.as_ref().map(|task| task.state) == old.task.as_ref().map(|task| task.state);
        if !same_marks {
            return Err(refused(
                EditReasonCode::StructureChanged,
                "タグを書くと、選んでいないノードの印まで変わって読まれるので、書き換えません",
            ));
        }
    }
    chosen
        .iter()
        .map(|id| {
            correspondence
                .selectable(*id)
                .and_then(|new_id| after.node(new_id))
                .map(target_of)
        })
        .collect::<Option<Vec<NodeTarget>>>()
        .ok_or_else(|| refused(EditReasonCode::StructureChanged, STRUCTURE_CHANGED))
}

// 空のキーを断る (GUI の通知にそのまま出るので、理由を書きすぎない)
fn key_invalid() -> EditSourceResult {
    refused(EditReasonCode::TagKeyInvalid, "タグのキーを空にできません")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_tags_key_drops_surrounding_spaces_and_a_leading_hash() {
        for (raw, key) in [
            ("k", "k"),
            ("#owner", "owner"),
            ("  #owner  ", "owner"),
            ("\u{3000}prio\u{3000}", "prio"),
            ("due-date", "due-date"),
        ] {
            assert_eq!(tag_key(raw).as_deref(), Some(key), "{raw:?}");
        }
    }

    #[test]
    fn edit_tags_key_refuses_only_empty_keys() {
        // 前後の空白と先頭の # を外して空になるキーだけは書けない (D-072)
        for raw in ["", "  ", "#"] {
            assert_eq!(tag_key(raw), None, "{raw:?}");
        }
        // 空白、:、#、%、$、"、, を含むキーも書ける (" で囲んで書く。B-134)
        for raw in ["a b", "a:b", "a#b", "a%b", "a$b", "a\"b", "a,b"] {
            assert_eq!(tag_key(raw).as_deref(), Some(raw), "{raw:?}");
        }
    }

    #[test]
    fn edit_tags_value_turns_line_breaks_into_spaces_and_empty_into_none() {
        assert_eq!(tag_value(Some("  a\r\nb  ")).as_deref(), Some("a b"));
        assert_eq!(
            tag_value(Some("a\u{2028}b\u{2029}c\rd")).as_deref(),
            Some("a b c d")
        );
        assert_eq!(tag_value(Some("   ")), None);
        assert_eq!(tag_value(Some("")), None);
        assert_eq!(tag_value(None), None);
    }
}
