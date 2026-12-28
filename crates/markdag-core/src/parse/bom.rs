// 文書の先頭の BOM (U+FEFF)。本文でも設定でもないので、原文を読む所は、外した残りを読む。行の数は変わらず、桁は BOM を数えない。
// 先頭に続くものを全部外すのは、Markdown の読み取りも先頭の 1 つを読み飛ばすため (1 つだけ外すと、2 つ続く文書で、行の判定と木がずれる)

/// 原文を、先頭に続く BOM と、その残りに分ける。BOM がなければ前は空
pub fn split_bom(source: &str) -> (&str, &str) {
    let text = source.trim_start_matches('\u{feff}');
    source.split_at(source.len() - text.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bom_only_the_run_at_the_start_is_split() {
        assert_eq!(split_bom(""), ("", ""));
        assert_eq!(split_bom("- a\n"), ("", "- a\n"));
        assert_eq!(split_bom("\u{feff}"), ("\u{feff}", ""));
        assert_eq!(
            split_bom("\u{feff}\u{feff}a\u{feff}\n\u{feff}b"),
            ("\u{feff}\u{feff}", "a\u{feff}\n\u{feff}b")
        );
    }
}
