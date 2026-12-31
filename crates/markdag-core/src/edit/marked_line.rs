// 原文なし。
// ノードの 1 行目を、印の前 (行頭と本文) と末尾の印の並びに分けて、タグを値ごとに書き換える。`[表示](URL)` と書いた値は、書いた字のまま残す。
// 値は隣の値、ほかのタグ、題の字と合わさって `[表示](URL)` に読まれることがあるので、書いた行の全体を読み直し、
// ねらいと違えば、そう読まれうる文字の値を " で囲む。
use std::collections::BTreeMap;

use super::blocks::FirstLine;
use super::lines::split_carriage;
use super::verify::same_tag;
use crate::model::tags::{fewest, link_ending_values, link_like_values, written_tag};
use crate::model::util::to_u32;
use crate::parse::{is_mark_line, merge_tags, parse_tag, trailing_marks, url_link, written_link};
use crate::types::{NodeTag, SourcePosition, TagLink, TagRef};

/// タグの値 1 つ
#[derive(Debug, Clone)]
pub(super) struct TagValue {
    pub(super) text: String,
    // index は使わない (タグの中の位置で決まる)
    link: Option<TagLink>,
}

impl TagValue {
    /// 文字の値
    pub(super) fn text(text: String) -> Self {
        let link = url_link(&text);
        TagValue { text, link }
    }

    /// written の全部が `[表示](URL)` の形なら、そのリンクの値
    pub(super) fn link(written: &str) -> Option<Self> {
        let (text, link) = written_link(written)?;
        Some(TagValue {
            text,
            link: Some(link),
        })
    }

    /// `[表示](URL)` と書いた字
    pub(super) fn written(&self) -> Option<&str> {
        self.link.as_ref()?.written.as_deref()
    }

    pub(super) fn has_link(&self) -> bool {
        self.link.is_some()
    }

    /// 文字も、書いた形も同じか (URL と題は、この 2 つで決まる)
    pub(super) fn is(&self, text: &str, written: Option<&str>) -> bool {
        self.text == text && self.written() == written
    }

    pub(super) fn is_same(&self, other: &TagValue) -> bool {
        self.is(&other.text, other.written())
    }
}

// 印の位置はタグの読み方に使わないので、何も指さない値
fn nowhere() -> SourcePosition {
    SourcePosition {
        line: 0,
        column: 0,
        length: 0,
    }
}

fn values_of(tag: &NodeTag) -> Vec<TagValue> {
    let mut links = tag.links.iter().peekable();
    let values = tag.values.iter().enumerate();
    values
        .map(|(index, text)| TagValue {
            text: text.clone(),
            link: links.next_if(|link| link.index as usize == index).cloned(),
        })
        .collect()
}

fn tag_of(key: &str, values: Vec<TagValue>) -> NodeTag {
    let links = values.iter().enumerate();
    let links = links.filter_map(|(index, value)| {
        Some(TagLink {
            index: to_u32(index),
            ..value.link.clone()?
        })
    });
    NodeTag {
        key: key.to_string(),
        links: links.collect(),
        values: values.into_iter().map(|value| value.text).collect(),
        at: nowhere(),
    }
}

// 1 行目の末尾の印 1 つ
struct Mark {
    // 前の空白
    gap: String,
    // 印の字 (`#キー:値`、`%名前`、`$名前`)
    text: String,
    // タグなら、解析が読むキーと値
    tag: Option<NodeTag>,
    // 書き換えたか足したタグ
    rewritten: bool,
}

/// 1 行目を、印の前 (行頭と本文)、末尾の印の並び、最後の印のあとの空白、行末の \r に分けたもの。つなげると行に戻る
pub(super) struct MarkedLine {
    head: String,
    marks: Vec<Mark>,
    tail: String,
    carriage: String,
    // 行末の印を外したので、残った行末の空白も外す
    trim_end: bool,
}

impl MarkedLine {
    /// 末尾の印は解析と同じく、markdag キーのある文書の、印を読む形の行でだけ読む
    pub(super) fn read(line: &str, extracted: bool) -> Self {
        let (content, carriage) = split_carriage(line);
        let found = if extracted && is_mark_line(content) {
            trailing_marks(content)
        } else {
            Vec::new()
        };
        let head_end = found.first().map_or(content.len(), |mark| mark.start);
        let tail_start = found.last().map_or(content.len(), |mark| mark.token.end);
        let marks = found
            .iter()
            .map(|mark| {
                let text = &content[mark.token.clone()];
                Mark {
                    gap: content[mark.start..mark.token.start].to_string(),
                    text: text.to_string(),
                    tag: (text.starts_with('#')).then(|| parse_tag(text, &mark.links, nowhere())),
                    rewritten: false,
                }
            })
            .collect();
        MarkedLine {
            head: content[..head_end].to_string(),
            marks,
            tail: content[tail_start..].to_string(),
            carriage: carriage.to_string(),
            trim_end: false,
        }
    }

    fn tag_at(&self, at: usize) -> Option<&NodeTag> {
        self.marks.get(at)?.tag.as_ref()
    }

    /// そのキーのタグの位置 (書かれた順)
    pub(super) fn places(&self, key: &str) -> Vec<usize> {
        let marks = self.marks.iter().enumerate();
        marks
            .filter(|(_, mark)| mark.tag.as_ref().is_some_and(|tag| tag.key == key))
            .map(|(at, _)| at)
            .collect()
    }

    /// そのキーの最初のタグの位置
    pub(super) fn find(&self, key: &str) -> Option<usize> {
        self.places(key).first().copied()
    }

    /// そのキーのタグがあり、どれも値を持たないか
    pub(super) fn is_bare(&self, key: &str) -> bool {
        let mut tags = (self.marks.iter())
            .filter_map(|mark| mark.tag.as_ref())
            .filter(|tag| tag.key == key)
            .peekable();
        tags.peek().is_some() && tags.all(|tag| tag.values.is_empty())
    }

    /// at の位置のタグの値
    pub(super) fn values(&self, at: usize) -> Vec<TagValue> {
        self.tag_at(at).map(values_of).unwrap_or_default()
    }

    /// wanted の値を持つ最初のタグの位置と、その中の何番目の値か (値のないタグなら None)。
    /// 値のないタグを指せるのは、同じキーのどのタグにも値がないときだけ (値があれば、図にもパネルにも、値のないタグとしては出ない)。
    /// 値のないタグに書いた字はないので、written があれば、どれにも合わない
    pub(super) fn find_value(&self, wanted: &TagRef) -> Option<(usize, Option<usize>)> {
        let Some(text) = &wanted.value else {
            let at = self.find(&wanted.key)?;
            let is_same = wanted.written.is_none() && self.is_bare(&wanted.key);
            return is_same.then_some((at, None));
        };
        self.places(&wanted.key).into_iter().find_map(|at| {
            let values = self.values(at);
            let mut values = values.iter();
            let index = values.position(|value| value.is(text, wanted.written.as_deref()))?;
            Some((at, Some(index)))
        })
    }

    /// 解析が読むタグの並び (同じキーは最初の位置に値をつなげる)
    pub(super) fn tags(&self) -> Vec<NodeTag> {
        merge_tags(
            self.marks
                .iter()
                .filter_map(|mark| mark.tag.clone())
                .collect(),
        )
    }

    /// at の位置の印を、そのタグに書き換える (前の空白は残す)
    pub(super) fn replace(&mut self, at: usize, key: &str, values: Vec<TagValue>) {
        if let Some(mark) = self.marks.get_mut(at) {
            let tag = tag_of(key, values);
            mark.text = written_tag(&tag, &[]);
            mark.tag = Some(tag);
            mark.rewritten = true;
        }
    }

    /// at の位置の印を、前の空白ごと外す。行末の印を外したら、残った行末の空白も外す
    pub(super) fn remove(&mut self, at: usize) {
        if at >= self.marks.len() {
            return;
        }
        self.marks.remove(at);
        if at == self.marks.len() {
            self.tail.clear();
            self.trim_end = true;
        }
    }

    /// at の位置のタグの値を values にする。値がなくなれば、タグごと外す
    pub(super) fn keep_values(&mut self, at: usize, key: &str, values: Vec<TagValue>) {
        if values.is_empty() {
            self.remove(at);
        } else {
            self.replace(at, key, values);
        }
    }

    /// 印の並びの at の位置に、空白 1 つとそのタグを足す (並びの末尾なら、行末の空白は外す)
    pub(super) fn insert(&mut self, at: usize, key: &str, values: Vec<TagValue>) {
        let tag = tag_of(key, values);
        let at = at.min(self.marks.len());
        if at == self.marks.len() {
            self.tail.clear();
        }
        if self.marks.is_empty() {
            let head = self.head.trim_end_matches([' ', '\t']).len();
            self.head.truncate(head);
        }
        let mark = Mark {
            gap: " ".to_string(),
            text: written_tag(&tag, &[]),
            tag: Some(tag),
            rewritten: true,
        };
        self.marks.insert(at, mark);
    }

    /// 印の並びの末尾にそのタグを足す
    pub(super) fn append(&mut self, key: &str, values: Vec<TagValue>) {
        self.insert(self.marks.len(), key, values);
    }

    /// 書いた行がねらいのタグに読まれるまで、`[表示](URL)` に読まれうる文字の値を、書き換えたタグのものから順に " で囲む。
    /// 題の `[` は囲めないので、それでも足りなければ、リンクの終わりに読まれうる値も囲む。
    /// 全部囲んでも読まれなければ、囲まないままにする (書いたあとの確かめが断る)
    pub(super) fn guard_texts(&mut self) {
        if self.reads_back() {
            return;
        }
        let tags: Vec<Option<NodeTag>> = self.marks.iter().map(|mark| mark.tag.clone()).collect();
        let written: Vec<String> = self.marks.iter().map(|mark| mark.text.clone()).collect();
        let mut places: Vec<usize> = (0..self.marks.len()).collect();
        places.sort_by_key(|at| !self.marks[*at].rewritten);
        // (印の位置、値の添字)
        let mut values: Vec<(usize, usize)> = Vec::new();
        for wanted in [link_like_values, link_ending_values] {
            for &at in &places {
                let found = tags[at].as_ref().map(wanted).unwrap_or_default();
                values.extend(found.into_iter().map(|index| (at, index)));
            }
        }
        let quote = |line: &mut Self, count: usize| {
            let mut kept: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
            for (at, index) in &values[..count] {
                kept.entry(*at).or_default().push(*index);
            }
            for (at, mark) in line.marks.iter_mut().enumerate() {
                mark.text = match (kept.get_mut(&at), &tags[at]) {
                    (Some(kept), Some(tag)) => {
                        kept.sort_unstable();
                        written_tag(tag, kept)
                    }
                    _ => written[at].clone(),
                };
            }
        };
        let enough = fewest(values.len(), |count| {
            quote(self, count);
            self.reads_back()
        });
        quote(self, enough.unwrap_or(0));
    }

    // 書いた行を読んだ印の位置と、タグのキー、値、リンクが、ねらいと同じか。見るのは、リンクに読まれうる字のある行だけ
    fn reads_back(&self) -> bool {
        let content = self.content();
        if !content.contains("](") {
            return true;
        }
        let found = trailing_marks(&content);
        let mut end = self.head.len();
        found.len() == self.marks.len()
            && self.marks.iter().zip(&found).all(|(mark, found)| {
                let start = end + mark.gap.len();
                end = start + mark.text.len();
                let reads_tag = |tag: &NodeTag| {
                    let read = parse_tag(&mark.text, &found.links, nowhere());
                    same_tag(tag, &read)
                };
                found.token == (start..end) && mark.tag.as_ref().is_none_or(reads_tag)
            })
    }

    fn content(&self) -> String {
        let mut content = self.head.clone();
        for mark in &self.marks {
            content.push_str(&mark.gap);
            content.push_str(&mark.text);
        }
        content.push_str(&self.tail);
        content
    }

    /// first は、書き換える前の行
    pub(super) fn text(&self, first: &FirstLine<'_>) -> String {
        let mut content = self.content();
        if self.trim_end {
            content = first.trimmed(&content);
        }
        format!("{content}{}", self.carriage)
    }
}
