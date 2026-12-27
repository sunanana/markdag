// 文字列の改行の位置の表。1 つの文字列から位置を何度も引くとき、行と桁を頭から数え直さないために、文字列ごとに 1 回作る。
// 添字は文字列の上のバイト、行は手前の改行 (LF) の数、桁は行の頭からのコードポイントの数で、どちらも 0 始まり。
// 長さを越える添字は、文字列の終わりを指すものとして扱う
use crate::model::util::js_slice;

#[derive(Debug, Clone)]
pub(crate) struct LineBreaks {
    // 改行の位置。小さい順
    offsets: Vec<usize>,
}

impl LineBreaks {
    pub(crate) fn new(text: &str) -> LineBreaks {
        LineBreaks {
            offsets: text.match_indices('\n').map(|(index, _)| index).collect(),
        }
    }

    pub(crate) fn line_of(&self, offset: usize) -> usize {
        self.offsets.partition_point(|index| *index < offset)
    }

    /// text は、表を作ったときの文字列
    pub(crate) fn column_of(&self, text: &str, offset: usize) -> usize {
        let line_start = match self.line_of(offset) {
            0 => 0,
            line => self.offsets[line - 1] + 1,
        };
        js_slice(text, line_start, offset).chars().count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 頭から数える素朴な方法
    fn counted(text: &str, offset: usize) -> (usize, usize) {
        let before = &text[..offset.min(text.len())];
        let line_start = before.rfind('\n').map_or(0, |index| index + 1);
        (
            before.matches('\n').count(),
            before[line_start..].chars().count(),
        )
    }

    #[test]
    fn line_breaks_match_counting_from_the_head() {
        for text in [
            "",
            "\n",
            "\n\n",
            "a",
            "a\n",
            "a: 1\nb: 2",
            "a: 1\nb: 2\n",
            "a: 1\r\nb: 2\r\n\r\n",
            "a\rb\nc",
            "名前: 値\n\n  - 👨‍👩‍👧 家族\n  - e\u{301}a\u{308}\n終わり",
        ] {
            let breaks = LineBreaks::new(text);
            let offsets = (0..text.len()).filter(|index| text.is_char_boundary(*index));
            for offset in offsets.chain(text.len()..text.len() + 3) {
                assert_eq!(
                    (breaks.line_of(offset), breaks.column_of(text, offset)),
                    counted(text, offset),
                    "{text:?} の {offset}"
                );
            }
        }
    }
}
