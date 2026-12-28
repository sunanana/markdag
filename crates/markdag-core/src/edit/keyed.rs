// 原文なし。
// markdag キーを足す前と後の読み方の比べ。キーを足すと変わってよいのは、項目の印の行から始まる見出し、引用、表、HTML が字になること、
// 行の終わりの印が印として読まれること、見出しや項目のすぐ下の引用が詳細になること、HTML が字になって下に書いた項目が出ること。
// ほかの字が消えたり、コードや表に読まれたり、入っている所やリンクの行き先が変わったりすれば、変わった所として返す。
use std::ops::Range;

use super::blocks::ParsedSource;
use super::cutting::is_bare_marker;
use super::lines::{is_blank, split_carriage};
use super::verify::{EMPTY_COMMENT, LineMap};
use crate::model::util::to_u32;
use crate::parse::{Leaf, LeafKind, trailing_marks};
use crate::types::LineSplice;

/// キーのない原文 before と、書き方を直してキーを足した原文 after
pub(super) struct Keyed<'k> {
    before: &'k ParsedSource<'k>,
    after: &'k ParsedSource<'k>,
    // キーを足して増えた行の数
    added: u32,
    // 書き方の直し
    lines: LineMap<'k>,
    // 直したあとの行 (キーを足す前の添字) の、直す前の行。書き直した行のすぐ下に足した行は、分けて書いた続きなので、書き直した行。
    // ほかに足した行と、下のブロックを分けるコメントは、すぐ下の行。直しがなければ空
    olds: Vec<u32>,
}

/// 読み方の変わる所
pub(super) struct Change {
    /// キーのない原文の行の範囲
    pub(super) lines: Range<u32>,
    /// 変わるものの種類の数
    pub(super) count: usize,
}

// 前と後の、行の重なるブロックのひとまとまり
#[derive(Default)]
struct Region<'k> {
    old: Vec<&'k Leaf>,
    new: Vec<&'k Leaf>,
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
        if !splices.is_empty() {
            olds.extend(next..to_u32(before.lines.len()));
        }
        Keyed {
            before,
            after,
            added: u32::try_from(added).unwrap_or_default(),
            lines: LineMap::new(splices),
            olds,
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
                let lines = start..end;
                found.push(Change { lines, count });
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
            && (old.kind == LeafKind::Html || old.text == new.text)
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

    // リンクと画像の行き先が、並びのとおりに残るか。増えてよいのは、参照の定義だった行の字だけ
    fn keeps_destinations(&self, region: &Region<'_>) -> bool {
        let old: Vec<&str> = destinations(&region.old);
        let mut new = destinations(&region.new).into_iter();
        if !old.iter().all(|url| new.any(|other| other == *url)) {
            return false;
        }
        let was_text = |line: u32| region.old.iter().any(|leaf| leaf.lines.contains(&line));
        let has_new_lines = (region.new.iter())
            .flat_map(|leaf| leaf.lines.clone())
            .any(|line| !was_text(self.old_line(line)));
        has_new_lines || destinations(&region.new).len() == old.len()
    }
}

fn destinations<'l>(leaves: &[&'l Leaf]) -> Vec<&'l str> {
    let texts = leaves
        .iter()
        .filter(|leaf| !matches!(leaf.kind, LeafKind::Code | LeafKind::Html));
    texts.flat_map(|leaf| leaf.text.lines()).collect()
}

/// 行の終わりの印を除くと、項目の印だけになる行か
pub(super) fn has_only_marks(line: &str) -> bool {
    let marks = trailing_marks(split_carriage(line).0);
    let head = marks.first().and_then(|mark| line.get(..mark.start));
    head.is_some_and(is_bare_marker)
}
