// 原文なし。
// markdag キーを足す前と後の読み方の比べ。キーを足すと変わってよいのは、項目の印の行から始まる見出し、引用、表、HTML が字になること、
// 行の終わりの印が印として読まれること (値に書いたリンクは、字からノードのタグの値へ移る)、ノードの 1 行目の HTML が字になること、
// 見出しや項目のすぐ下の引用が詳細になること、HTML が字になって下に書いた項目が出ること。
// ほかの字が消えたり、コードや表に読まれたり、入っている所やリンクの行き先が変わったりすれば、変わった所として返す。
use std::collections::{HashMap, HashSet};
use std::ops::Range;

use super::blocks::{ParsedSource, start_line};
use super::cutting::is_bare_marker;
use super::lines::{is_blank, split_carriage};
use super::verify::{EMPTY_COMMENT, LineMap};
use crate::model::util::to_u32;
use crate::parse::{
    BlockTag, Leaf, LeafKind, LeafLink, is_mark_line, normalize_link, trailing_marks,
};
use crate::types::{LineSplice, LostLink, NodeKind, OutlineNode};

/// キーのない原文 before と、書き方を直してキーを足した原文 after
pub(super) struct Keyed<'k> {
    before: &'k ParsedSource<'k>,
    after: &'k ParsedSource<'k>,
    // キーを足して増えた行の数
    added: u32,
    // 書き方の直し
    lines: LineMap<'k>,
    // 直したあとの行 (キーを足す前の添字) の、直す前の行。直しがなければ空
    olds: Vec<u32>,
    // キーを足した原文で、リンクの付いたタグを持つノード (図に出ない項目も) の始まる行
    tagged: HashSet<u32>,
}

/// 読み方の変わる所
pub(super) struct Change {
    /// キーのない原文の行の範囲
    pub(super) lines: Range<u32>,
    /// 変わるものの種類の数
    pub(super) count: usize,
    /// 字の中にもタグの値にも残らない、最初のリンクか画像 (行はキーのない原文のもの)
    pub(super) lost: Option<LostLink>,
}

// 前と後の、行の重なるブロックのひとまとまり
#[derive(Default)]
struct Region<'k> {
    old: Vec<&'k Leaf>,
    new: Vec<&'k Leaf>,
}

// 前の行と後の行 (行末の \r を除く) の長さと、終わりの同じ字の長さ。書き方の直しは行の頭を書き直すので、
// 前と後の行の同じ所は、行末から数えて決める
#[derive(Default)]
struct Tail {
    was: usize,
    now: usize,
    shared: usize,
}

impl Tail {
    fn of(was: &str, now: &str) -> Self {
        let (was, now) = (split_carriage(was).0, split_carriage(now).0);
        let pairs = was.bytes().rev().zip(now.bytes().rev());
        let shared = pairs.take_while(|(was, now)| was == now).count();
        #[cfg(test)]
        COMPARED.with(|count| count.set(count.get() + shared + 1));
        Tail {
            was: was.len(),
            now: now.len(),
            shared,
        }
    }

    // 後の行の at から行末までの字が前の行にもあれば、前の行での位置
    fn old_place(&self, at: usize) -> Option<usize> {
        let rest = self.now.checked_sub(at)?;
        (rest <= self.shared).then(|| self.was - rest)
    }
}

#[cfg(test)]
thread_local! {
    // 前と後の行を比べたバイトの数
    static COMPARED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl<'k> Keyed<'k> {
    /// 原文を書き直さずにキーを足したもの
    pub(super) fn new(before: &'k ParsedSource<'k>, after: &'k ParsedSource<'k>) -> Self {
        Self::over(before, after, &[])
    }

    /// 原文に splices を当ててからキーを足したもの
    pub(super) fn over(
        before: &'k ParsedSource<'k>,
        after: &'k ParsedSource<'k>,
        splices: &'k [LineSplice],
    ) -> Self {
        let grown =
            |splice: &LineSplice| splice.lines.len() as i64 - i64::from(splice.delete_count);
        let written = before.lines.len() as i64 + splices.iter().map(grown).sum::<i64>();
        let added = after.lines.len() as i64 - written;
        let olds = if splices.is_empty() {
            Vec::new()
        } else {
            old_lines(splices, before.lines.len())
        };
        let asides = after.before_heading.iter().map(|aside| &aside.node);
        let tagged = (after.parsed.nodes.iter().chain(asides))
            .filter(|node| node.tags.iter().any(|tag| !tag.links.is_empty()))
            .filter_map(|node| Some(node.lines.as_ref()?.start));
        Keyed {
            before,
            after,
            added: u32::try_from(added).unwrap_or_default(),
            lines: LineMap::new(splices),
            olds,
            tagged: tagged.collect(),
        }
    }

    /// 変わってよいもののほかに読み方の変わる所 (文書の順)
    pub(super) fn changed(&self) -> Vec<Change> {
        let mut found = Vec::new();
        let (mut old, mut new) = (
            self.before.leaves.iter().peekable(),
            self.after.leaves.iter().peekable(),
        );
        loop {
            let starts = [
                old.peek().map(|leaf| leaf.lines.start),
                new.peek().map(|leaf| self.old_line(leaf.lines.start)),
            ];
            let Some(start) = starts.into_iter().flatten().min() else {
                break;
            };
            let mut end = start + 1;
            let mut region = Region::default();
            loop {
                if let Some(leaf) = old.next_if(|leaf| leaf.lines.start < end) {
                    end = end.max(leaf.lines.end);
                    region.old.push(leaf);
                } else if let Some(leaf) = new.next_if(|leaf| self.old_line(leaf.lines.start) < end)
                {
                    end = end.max(self.old_line(leaf.lines.end));
                    region.new.push(leaf);
                } else {
                    break;
                }
            }
            let count = self.changes_in(start, &region);
            if count > 0 {
                found.push(Change {
                    lines: start..end,
                    count,
                    lost: self.kept_links(&region).0,
                });
            }
        }
        found
    }

    fn old_line(&self, line: u32) -> u32 {
        let line = line.saturating_sub(self.added);
        self.olds.get(line as usize).copied().unwrap_or(line)
    }

    fn new_line(&self, line: u32) -> u32 {
        self.lines.get(line).unwrap_or(line) + self.added
    }

    // 行を書き直した行の範囲。次の行へ移した字の行も入る。前の行につないで無くなった行は、つないだ先の行
    fn new_lines(&self, line: u32) -> Range<u32> {
        let start = (0..=line).rev().find_map(|line| self.lines.get(line));
        let start = start.unwrap_or_default() + self.added;
        let next = self.lines.get(line + 1).map(|next| next + self.added);
        start..next.unwrap_or_default().max(start + 1)
    }

    fn changes_in(&self, start: u32, region: &Region<'_>) -> usize {
        if self.is_same(region) {
            return 0;
        }
        let kind = region.old.first().map_or(LeafKind::Text, |leaf| leaf.kind);
        let is_opening =
            self.is_item_line(start) && (kind != LeafKind::Text || self.is_quoted(start));
        let is_bare = self.is_bare(start);
        if !(is_opening || is_bare) {
            return 1;
        }
        // HTML だった所は、中に書いた字が Markdown として読まれる
        if is_opening && kind == LeafKind::Html {
            return 0;
        }
        let kept = [
            self.has_no_new_kind(region),
            self.has_no_new_definition(region),
            self.keeps_lines(region, is_opening),
            self.keeps_codes(region),
            self.keeps_destinations(region),
        ];
        kept.into_iter().filter(|is_kept| !is_kept).count()
    }

    fn is_same(&self, region: &Region<'_>) -> bool {
        let (&[old], &[new]) = (region.old.as_slice(), region.new.as_slice()) else {
            return false;
        };
        old.lines.start == self.old_line(new.lines.start)
            && old.kind == new.kind
            && old.depth == new.depth
            && match old.kind {
                LeafKind::Html => true,
                LeafKind::Code => old.text == new.text,
                _ => self.kept_links(region) == (None, false),
            }
    }

    // 印の行から項目が始まるか。最初の見出しより前の、図に出ない項目も数える
    fn is_item_line(&self, line: u32) -> bool {
        self.before.has_items(line..line + 1)
            || (self.before.before_heading.iter())
                .filter_map(|aside| aside.head.marker)
                .any(|marker| marker.line == line)
    }

    fn is_quoted(&self, line: u32) -> bool {
        let line = self.before.lines.get(line as usize);
        line.is_some_and(|line| line.contains('>'))
    }

    // 行の終わりの印を除くと、項目の印だけになる行か
    fn is_bare(&self, line: u32) -> bool {
        self.before
            .lines
            .get(line as usize)
            .is_some_and(|line| has_only_marks(line))
    }

    // コード、表、見出し、区切り線が新しくできていないか。印だけの行の下の HTML は、字の中の HTML と同じに見える
    fn has_no_new_kind(&self, region: &Region<'_>) -> bool {
        let count = |leaves: &[&Leaf], kind: LeafKind| {
            leaves.iter().filter(|leaf| leaf.kind == kind).count()
        };
        [
            LeafKind::Code,
            LeafKind::Table,
            LeafKind::Heading,
            LeafKind::Break,
        ]
        .into_iter()
        .all(|kind| count(&region.new, kind) <= count(&region.old, kind))
    }

    // 字だった行が、段落の頭の参照の定義になっていないか
    fn has_no_new_definition(&self, region: &Region<'_>) -> bool {
        let mut lines = region.old.iter().flat_map(|leaf| leaf.lines.clone());
        let may_define = lines.any(|line| {
            let line = self.before.lines.get(line as usize);
            line.is_some_and(|line| line.contains("]:"))
        });
        let starts = |read: &ParsedSource<'_>, line: u32| {
            let mut definitions = read.body().definitions.iter();
            definitions.any(|found| found.lines.start == line)
        };
        !may_define
            || (region.old.iter().flat_map(|leaf| leaf.lines.clone()))
                .all(|line| !starts(self.after, self.new_line(line)) || starts(self.before, line))
    }

    // 字のある行がどれも残り、入っている項目と引用の数が変わらないか。引用から始まる項目では、引用だった分だけ浅くなってよい
    fn keeps_lines(&self, region: &Region<'_>, is_opening: bool) -> bool {
        let own_depth = region.new.first().map_or(0, |leaf| leaf.depth);
        let is_kept = |old: &Leaf, line: u32| {
            let is_empty = |line: &&str| is_blank(line);
            if self.before.lines.get(line as usize).is_none_or(is_empty) || self.is_bare(line) {
                return true;
            }
            let written = self.new_lines(line);
            let covering =
                |leaf: &&&Leaf| leaf.lines.start < written.end && written.start < leaf.lines.end;
            region.new.iter().find(covering).is_some_and(|new| {
                new.depth == old.depth
                    || (is_opening && (own_depth..old.depth).contains(&new.depth))
            })
        };
        (region.old.iter()).all(|old| old.lines.clone().all(|line| is_kept(old, line)))
    }

    fn keeps_codes(&self, region: &Region<'_>) -> bool {
        let codes = |leaves: &[&Leaf]| -> Vec<String> {
            let codes = leaves.iter().filter(|leaf| leaf.kind == LeafKind::Code);
            codes.map(|leaf| leaf.text.clone()).collect()
        };
        codes(&region.old) == codes(&region.new)
    }

    // リンクと画像がどれも残るか。増えてよいのは、参照の定義だった行の字だけ
    fn keeps_destinations(&self, region: &Region<'_>) -> bool {
        let was_text = |line: u32| region.old.iter().any(|leaf| leaf.lines.contains(&line));
        let has_new_lines = || {
            let mut lines = region.new.iter().flat_map(|leaf| leaf.lines.clone());
            lines.any(|line| !was_text(self.old_line(line)))
        };
        let (lost, has_more) = self.kept_links(region);
        lost.is_none() && (!has_more || has_new_lines())
    }

    // 前のリンクと画像は、ノードのタグの値に移るか、字の中に並びのとおりに残る。どちらでもない最初のものと、字の中に新しくできたものがあるか。
    // タグの値では増えてよい (前の字がリンクを隠していることがある)。
    // タグへ移るリンクのないまとまりでは、行き先の並びだけを見る。あるまとまりでは、行き先と種類に加えて、もとと同じ所から読んだものだけを
    // 同じとみて、HTML で書いた `<a …>` と `<img …>` も同じに見る
    fn kept_links(&self, region: &Region<'_>) -> (Option<LostLink>, bool) {
        // タグへ移らないリンクと画像 (行と一緒に)
        let mut left: Vec<(u32, &LeafLink)> = Vec::new();
        let mut has_moved = false;
        for leaf in &region.old {
            let tags = self.tag_links(leaf);
            for link in &leaf.links {
                let is_markdown = !link.is_image && !link.is_html;
                let href = (link.row == 0 && is_markdown).then(|| tags.get(&link.column));
                let is_tag = href.flatten() == Some(&normalize_link(&link.target));
                has_moved |= is_tag;
                if !is_tag {
                    left.push((leaf.lines.start + link.row, link));
                }
            }
        }
        let is_seen = |(_, link): &(u32, &LeafLink)| has_moved || !link.is_html;
        left.retain(is_seen);
        let new = region.new.iter().flat_map(|leaf| {
            let links = leaf.links.iter();
            links.map(|link| (leaf.lines.start + link.row, link))
        });
        let mut new = new.filter(is_seen).peekable();
        let (mut lost, mut has_more) = (None, false);
        // いま比べている後の行と、その行のもとの行との同じ終わり
        let mut row: Option<(u32, Tail)> = None;
        for (line, link) in left {
            let mut is_same = |(at, other): &(u32, &LeafLink)| {
                if other.target != link.target {
                    return false;
                }
                if !has_moved {
                    return true;
                }
                if (other.is_image, other.is_html) != (link.is_image, link.is_html) {
                    return false;
                }
                let (_, tail) = match row.take() {
                    Some(known) if known.0 == *at => row.insert(known),
                    _ => row.insert((*at, self.tail(self.old_line(*at), *at))),
                };
                self.old_line(*at) == line && tail.old_place(other.column) == Some(link.column)
            };
            if new.next_if(&mut is_same).is_some()
                || (link.is_html && self.reads_html_as_text(line))
            {
                continue;
            }
            has_more |= new.peek().is_some();
            if !new.any(|other| is_same(&other)) {
                lost.get_or_insert(LostLink {
                    line,
                    is_image: link.is_image,
                });
            }
        }
        (lost, has_more || new.peek().is_some())
    }

    // キーを足すと、見出しか項目の 1 行目になって、書いた HTML が字に読まれる行か。字が次の行から始まる、印だけの行は違う
    fn reads_html_as_text(&self, line: u32) -> bool {
        let line = self.new_line(line);
        let is_own = |node: &OutlineNode| start_line(node) == Some(line);
        let has_text =
            (self.after.lines.get(line as usize)).is_some_and(|row| !is_bare_marker(row));
        let mut nodes = self.after.nodes_from(line).take_while(|node| is_own(node));
        let asides = &self.after.before_heading;
        let first = asides.partition_point(|aside| start_line(&aside.node) < Some(line));
        let mut asides = asides[first..]
            .iter()
            .take_while(|aside| is_own(&aside.node));
        has_text
            && (nodes.any(|node| self.after.kind_of(node) != NodeKind::Block)
                || asides
                    .any(|aside| matches!(aside.tag, Some(BlockTag::Heading(_) | BlockTag::Li))))
    }

    fn tail(&self, old: u32, new: u32) -> Tail {
        let row = |lines: &[&'k str], line: u32| lines.get(line as usize).copied();
        match (row(&self.before.lines, old), row(&self.after.lines, new)) {
            (Some(was), Some(now)) => Tail::of(was, now),
            _ => Tail::default(),
        }
    }

    // 段落か見出しの 1 行目の終わりの印が、キーを足すとノードのタグに読まれるとき、その値のリンクの、前の行での始まりの位置と行き先
    fn tag_links(&self, old: &Leaf) -> HashMap<usize, String> {
        let line = self.new_line(old.lines.start);
        if !self.tagged.contains(&line) || !matches!(old.kind, LeafKind::Text | LeafKind::Heading) {
            return HashMap::new();
        }
        let now = self.after.lines.get(line as usize).copied();
        let now = split_carriage(now.unwrap_or_default()).0;
        if !is_mark_line(now) {
            return HashMap::new();
        }
        let tail = self.tail(old.lines.start, line);
        let links = trailing_marks(now).into_iter().flat_map(|mark| {
            let start = mark.token.start;
            (mark.links.into_iter()).map(move |link| (start + link.range.start, link.href))
        });
        links
            .filter_map(|(at, href)| Some((tail.old_place(at)?, href)))
            .collect()
    }
}

/// splices を当てたあとの行ごとの、当てる前の行 (添字)。書き直した行のすぐ下に足した行は、分けて書いた続きなので、書き直した行。
/// ほかに足した行と、下のブロックを分けるコメントは、すぐ下の行。count は、当てる前の行の数
pub(super) fn old_lines(splices: &[LineSplice], count: usize) -> Vec<u32> {
    let mut olds = Vec::new();
    let (mut next, mut is_rewritten) = (0, false);
    for splice in splices {
        is_rewritten &= next == splice.start;
        olds.extend(next..splice.start);
        next = splice.start + splice.delete_count;
        for (line, row) in (splice.start..).zip(&splice.lines) {
            let is_added = line >= next;
            let is_split = is_added && (is_rewritten || splice.delete_count > 0);
            olds.push(match next.checked_sub(1) {
                Some(last) if is_split && row.trim() != EMPTY_COMMENT => last,
                _ => line.min(next),
            });
        }
        is_rewritten = splice.delete_count > 0;
    }
    olds.extend(next..to_u32(count));
    olds
}

/// 行の終わりの印を除くと、項目の印だけになる行か
pub(super) fn has_only_marks(line: &str) -> bool {
    let marks = trailing_marks(split_carriage(line).0);
    let head = marks.first().and_then(|mark| line.get(..mark.start));
    head.is_some_and(is_bare_marker)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1 行に count 個のリンクのある文書にキーを足して、断らずに比べたバイトの数
    fn compared(line: &str, count: usize) -> usize {
        let links = vec!["[a](u)"; count];
        let line = line
            .replace("<値>", &links.join(","))
            .replace("<字>", &links.join(" "));
        let before = format!("# R\n{line}\n");
        let after = format!("---\nmarkdag:\n---\n{before}");
        let (before, after) = (ParsedSource::read(&before), ParsedSource::read(&after));
        COMPARED.set(0);
        assert!(
            Keyed::new(&before, &after).changed().is_empty(),
            "{line:.30}"
        );
        COMPARED.get()
    }

    #[test]
    fn the_same_end_of_a_row_is_compared_once_for_all_links() {
        for line in [
            "- n #k:<値>",
            "- n <字> #k:[t](u)",
            "- n #k:[t](u)\n  <字>",
            "- n <字> #k:<値>\n  <字>\n  <字>",
        ] {
            let (few, many) = (compared(line, 50), compared(line, 200));
            assert!(few > 50, "{line}: {few}");
            // リンクごとに行を比べ直すと、リンクの数の 2 乗で増える
            assert!(many < few * 5, "{line}: {few} → {many}");
        }
    }
}
