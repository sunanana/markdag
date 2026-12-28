// コードの囲み (``` と ~~~) の行を、本文を読む前に、原文の行を上から順に見て決める。
// 印を取り除くのは本文を読む前なので、読んだ木は使えない。閉じるのは、開きと同じ字が同じ数以上並び、あとに字のない行と、
// 囲みの入った項目の終わり (中身の桁まで字下げのない行)。囲みがどの項目の中かを知るため、開いている項目の中身の桁を持ち回る。
use std::sync::LazyLock;

use regex::Regex;

use super::definitions::definition_lines;

const TAB_STOP: usize = 4;
// この幅だけ中身の桁より深い行は、字下げのコード
const CODE_INDENT: usize = 4;
// 囲みの記号の最小の数
const SHORTEST: usize = 3;

/// 行が、コードの囲みのどこか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FenceLine {
    Outside,
    /// 開きの行。囲みの記号の桁
    Open(usize),
    Inside,
    Close,
}

// 決まった字のある行で終わる HTML のブロックの、書き始めと終わりの字
static HTML_UNTIL_TEXT: LazyLock<[(Regex, Regex); 5]> = LazyLock::new(|| {
    [
        (
            r"(?i)^<(?:script|pre|textarea|style)(?:[ \t\x0b\x0c>]|$)",
            r"(?i)</(?:script|pre|textarea|style)>",
        ),
        (r"^<!--", r"-->"),
        (r"^<\?", r"\?>"),
        (r"^<![A-Za-z]", r">"),
        (r"^<!\[CDATA\[", r"\]\]>"),
    ]
    .map(|(start, end)| {
        let read = |pattern| Regex::new(pattern).expect("固定の正規表現");
        (read(start), read(end))
    })
});
// 空行で終わる HTML のブロックの書き始めのうち、段落に割り込めるもの (決まった名前のタグ)
static HTML_BLOCK_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)^</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|",
        r"dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|",
        r"li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|search|summary|table|tbody|td|",
        r"tfoot|th|thead|title|tr|track|ul)(?:[ \t\x0b\x0c]|/?>|$)",
    ))
    .expect("固定の正規表現")
});
// 割り込めないもの (ほかのタグ 1 つだけの行)
static HTML_LONE_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^<(?:/[A-Za-z][A-Za-z0-9-]*[ \t]*|[A-Za-z][A-Za-z0-9-]*",
        r#"(?:[ \t]+[A-Za-z_:][A-Za-z0-9:._-]*(?:[ \t]*=[ \t]*(?:[^ \t"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*/?)>[ \t]*$"#,
    ))
    .expect("固定の正規表現")
});

// 開いている HTML のブロック。中の行は、囲みにも項目にも読まれない
struct Html {
    // ブロックの入った項目の、中身の桁
    content: usize,
    // 終わりの字。なければ空行で終わる
    end: Option<&'static Regex>,
}

struct Fence {
    mark: u8,
    count: usize,
    // 囲みの入った項目の、中身の桁
    content: usize,
}

/// 行を上から順に受け取り、囲みの行かを答える
pub(crate) struct Fences {
    // 項目の 1 行目を、ブロックの書き始めでも文字として読むか
    literal_first_lines: bool,
    // 開いている項目の、中身の桁 (外側から)
    items: Vec<usize>,
    // 直前の行が、中身のない項目の印だけか。すぐあとが空行なら、その項目は終わる
    bare: bool,
    // 直前の行が段落か。字下げの足りない行も、段落の続きに読まれる
    paragraph: bool,
    // その段落が引用の中か
    quoted: bool,
    // その段落が参照の定義の形で始まるなら、いままでの行。定義は中身に数えられないので、定義だけの段落は、下線の見出しにならない
    definitions: Vec<String>,
    // その段落が、いちばん深い項目の最初の中身か
    first_in_item: bool,
    // いちばん深い項目に、参照の定義と空行しかないか。もう 1 つ空行が続くと、その項目は終わる
    only_definitions: bool,
    // 直前の行が段落なら、それを表の見出しの行と見たときの列の数
    columns: usize,
    // 直前の行が表か。段落と違い、どの印の行も項目を始める
    table: bool,
    open: Option<Fence>,
    html: Option<Html>,
}

impl Fences {
    /// literal_first_lines は、markdag の記法を読む文書か。content は、初めの行の入る項目の、中身の桁 (項目の外なら 0)
    pub(crate) fn new(literal_first_lines: bool, content: usize) -> Self {
        Fences {
            literal_first_lines,
            items: vec![content],
            bare: false,
            paragraph: false,
            quoted: false,
            definitions: Vec::new(),
            first_in_item: false,
            only_definitions: false,
            columns: 0,
            table: false,
            open: None,
            html: None,
        }
    }

    /// 次の行 (行末の \r は付いていてもよい)
    pub(crate) fn next(&mut self, line: &str) -> FenceLine {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let (indent, text) = split_indent(line, 0);
        if text.is_empty() {
            return self.blank();
        }
        if let Some(fence) = &self.open {
            if indent >= fence.content {
                if indent < fence.content + CODE_INDENT && fence.is_closed_by(text) {
                    self.open = None;
                    return FenceLine::Close;
                }
                return FenceLine::Inside;
            }
            self.open = None;
        }
        if let Some(html) = self.html.take().filter(|html| indent >= html.content) {
            if html.end.is_none_or(|end| !end.is_match(text)) {
                self.html = Some(html);
            }
            return FenceLine::Outside;
        }
        self.outside(indent, text)
    }

    fn blank(&mut self) -> FenceLine {
        if self.open.is_some() {
            return FenceLine::Inside;
        }
        if self.html.as_ref().is_some_and(|html| html.end.is_some()) {
            return FenceLine::Outside;
        }
        self.html = None;
        if self.bare || self.only_definitions {
            self.items.pop();
        }
        self.bare = false;
        self.only_definitions = self.paragraph && self.first_in_item && self.has_only_definitions();
        self.paragraph = false;
        self.table = false;
        FenceLine::Outside
    }

    // 開いている段落の行が、参照の定義だけか
    fn has_only_definitions(&self) -> bool {
        let lines: Vec<&str> = self.definitions.iter().map(String::as_str).collect();
        !lines.is_empty() && definition_lines(&lines) == lines.len()
    }

    // 段落の初めの行
    fn start_paragraph(&mut self, text: &str) {
        self.paragraph = true;
        self.definitions.clear();
        if text.starts_with('[') {
            self.definitions.push(text.to_string());
        }
    }

    fn outside(&mut self, indent: usize, text: &str) -> FenceLine {
        let depth = self.items.iter().take_while(|&&at| at <= indent).count();
        let content = depth
            .checked_sub(1)
            .and_then(|last| self.items.get(last))
            .copied()
            .unwrap_or_default();
        let is_code = indent >= content + CODE_INDENT;
        if self.paragraph {
            let inside = depth == self.items.len() && !self.quoted;
            if inside && !is_code && is_underline(text) {
                if !self.has_only_definitions() {
                    self.paragraph = false;
                    return FenceLine::Outside;
                }
                self.definitions.clear();
                self.columns = 0;
            }
            // 段落のすぐ下の行は、別のブロックを始めなければ、字下げによらず段落の続き
            if is_code || !starts_block(text, inside) {
                let columns = columns(text);
                self.table = inside && !is_code && is_delimiters(text) && columns == self.columns;
                self.paragraph = !self.table;
                self.columns = columns;
                if !self.definitions.is_empty() {
                    self.definitions.push(text.to_string());
                }
                return FenceLine::Outside;
            }
        }
        if self.table && depth == self.items.len() && !is_code && !starts_block(text, false) {
            return FenceLine::Outside;
        }
        self.table = false;
        self.first_in_item = (self.bare || self.only_definitions) && depth == self.items.len();
        self.items.truncate(depth);
        self.bare = false;
        self.only_definitions = false;
        self.block(indent, content, text)
    }

    // 段落の続きでない行。content は、行の入る項目の中身の桁
    fn block(&mut self, indent: usize, content: usize, text: &str) -> FenceLine {
        let (mut indent, mut content, mut text) = (indent, content, text);
        let mut first_line = false;
        loop {
            (self.paragraph, self.quoted) = (false, false);
            if indent >= content + CODE_INDENT && !(first_line && self.literal_first_lines) {
                return FenceLine::Outside;
            }
            if !is_break(text)
                && let Some(marker) = marker_len(text)
            {
                let after = indent + marker;
                let (start, rest) = split_indent(&text[marker..], after);
                self.bare = rest.is_empty();
                content = match start - after {
                    _ if self.bare => after + 1,
                    gap if gap <= CODE_INDENT => start,
                    // 字下げのコードの書き始めを文字にすると、コードの字下げの分だけ浅くなる
                    gap if self.literal_first_lines => after + (gap - 1) % CODE_INDENT + 1,
                    _ => after + 1,
                };
                self.items.push(content);
                self.first_in_item = true;
                if self.bare {
                    return FenceLine::Outside;
                }
                (indent, text, first_line) = (start, rest, true);
                continue;
            }
            if first_line && self.literal_first_lines {
                self.start_paragraph(text);
                // 文字として読む 1 行目は、表の見出しにならない
                self.columns = 0;
                return FenceLine::Outside;
            }
            if let Some((mark, count)) = opening(text) {
                self.open = Some(Fence {
                    mark,
                    count,
                    content,
                });
                return FenceLine::Open(indent);
            }
            if let Some(end) = html_opening(text, false) {
                if end.is_none_or(|end| !end.is_match(text)) {
                    self.html = Some(Html { content, end });
                }
                return FenceLine::Outside;
            }
            self.quoted = text.starts_with('>');
            let text = text.trim_start_matches(['>', ' ', '\t']);
            if !(text.is_empty()
                || is_break(text)
                || is_heading(text)
                || opening(text).is_some()
                || html_opening(text, false).is_some())
            {
                self.start_paragraph(text);
            }
            self.columns = columns(text);
            return FenceLine::Outside;
        }
    }
}

impl Fence {
    fn is_closed_by(&self, text: &str) -> bool {
        let rest = text.trim_start_matches(char::from(self.mark));
        text.len() - rest.len() >= self.count && rest.trim_end_matches([' ', '\t']).is_empty()
    }
}

// 行頭の空白を進めた桁 (タブは次の 4 の倍数まで) と、残りの字。start は行頭の桁
fn split_indent(line: &str, start: usize) -> (usize, &str) {
    let text = line.trim_start_matches([' ', '\t']);
    let column = line[..line.len() - text.len()]
        .bytes()
        .fold(start, |column, c| match c {
            b'\t' => column + TAB_STOP - column % TAB_STOP,
            _ => column + 1,
        });
    (column, text)
}

// 囲みの開きの記号と、その数。` の囲みは、あとの字に ` があると囲みにならない
fn opening(text: &str) -> Option<(u8, usize)> {
    let mark = *text.as_bytes().first()?;
    if !matches!(mark, b'`' | b'~') {
        return None;
    }
    let rest = text.trim_start_matches(char::from(mark));
    let count = text.len() - rest.len();
    (count >= SHORTEST && !(mark == b'`' && rest.contains('`'))).then_some((mark, count))
}

// HTML のブロックの書き始めなら、その終わりの字 (空行で終わるものは None)。interrupts は、段落と同じ項目の中の、そのすぐ下の行か
fn html_opening(text: &str, interrupts: bool) -> Option<Option<&'static Regex>> {
    if !text.starts_with('<') {
        return None;
    }
    let until_text = HTML_UNTIL_TEXT
        .iter()
        .find(|(start, _)| start.is_match(text));
    if let Some((_, end)) = until_text {
        return Some(Some(end));
    }
    (HTML_BLOCK_TAG.is_match(text) || !interrupts && HTML_LONE_TAG.is_match(text)).then_some(None)
}

// 項目の印の長さ。あとに空白か行末が要る
fn marker_len(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let digits = bytes.iter().take_while(|c| c.is_ascii_digit()).count();
    let len = match (digits, bytes.get(digits)?) {
        (0, b'-' | b'*' | b'+') => 1,
        (1..=9, b'.' | b')') => digits + 1,
        _ => return None,
    };
    matches!(bytes.get(len), None | Some(b' ' | b'\t')).then_some(len)
}

// 段落のすぐ下に書いて、段落の続きにならない行か。inside は、行が段落と同じ項目の中か (同じ項目の中では、
// 中身のない項目と、1 以外の番号から始まる項目と、決まった名前でないタグ 1 つの行は、段落に割り込めない)
fn starts_block(text: &str, inside: bool) -> bool {
    let interrupts = |marker: usize| {
        !inside
            || !text[marker..].trim_matches([' ', '\t']).is_empty()
                && (marker == 1 || text[..marker - 1].parse() == Ok(1))
    };
    is_break(text)
        || is_heading(text)
        || text.starts_with('>')
        || opening(text).is_some()
        || html_opening(text, inside).is_some()
        || marker_len(text).is_some_and(interrupts)
}

fn is_heading(text: &str) -> bool {
    let rest = text.trim_start_matches('#');
    (1..=6).contains(&(text.len() - rest.len()))
        && (rest.is_empty() || rest.starts_with([' ', '\t']))
}

fn is_break(text: &str) -> bool {
    text.starts_with(['-', '*', '_']) && {
        let mark = &text[..1];
        text.matches(mark).count() >= 3
            && text.replace(mark, "").trim_matches([' ', '\t']).is_empty()
    }
}

// 表の行の、列の数
fn columns(text: &str) -> usize {
    if !text.contains('|') {
        return 1;
    }
    let text = text.strip_prefix('|').unwrap_or(text);
    let mut columns = 0;
    let mut filled = false;
    let mut chars = text.trim_end_matches([' ', '\t']).chars();
    while let Some(c) = chars.next() {
        filled = c != '|';
        columns += usize::from(!filled);
        if c == '\\' {
            chars.next();
        }
    }
    columns + usize::from(filled)
}

// 表の見出しの行のすぐ下の、区切りの行の形か
fn is_delimiters(text: &str) -> bool {
    let text = text.trim_matches([' ', '\t']);
    let text = text.strip_prefix('|').unwrap_or(text);
    let text = text.strip_suffix('|').unwrap_or(text);
    text.split('|').all(|cell| {
        let cell = cell.trim_matches([' ', '\t']);
        let cell = cell.strip_prefix(':').unwrap_or(cell);
        let cell = cell.strip_suffix(':').unwrap_or(cell);
        !cell.is_empty() && cell.bytes().all(|c| c == b'-')
    })
}

// 段落のすぐ下に書くと、段落を見出しにする下線
fn is_underline(text: &str) -> bool {
    let text = text.trim_end_matches([' ', '\t']);
    text.trim_matches('-').is_empty() || text.trim_matches('=').is_empty()
}

#[cfg(test)]
mod tests {
    use comrak::Arena;
    use comrak::nodes::NodeValue;
    use indexmap::IndexMap;

    use super::super::outline::parse_outline_body;
    use super::*;

    fn lines_of(body: &str, literal: bool) -> Vec<FenceLine> {
        let mut fences = Fences::new(literal, 0);
        body.split('\n').map(|line| fences.next(line)).collect()
    }

    // 読んだ木の、引用の外のコードの囲みの行 (1 始まりの、始まりと終わり)
    fn fenced(body: &str, literal: bool) -> Vec<(usize, usize)> {
        let arena = Arena::new();
        let read = parse_outline_body(&arena, body, literal, &IndexMap::new(), 0);
        let mut found: Vec<(usize, usize)> = read
            .document
            .descendants()
            .filter_map(|node| {
                let data = node.data();
                let at = data.sourcepos;
                let quoted = node
                    .ancestors()
                    .skip(1)
                    .any(|around| matches!(around.data().value, NodeValue::BlockQuote));
                match &data.value {
                    // 閉じのない囲みでは、木の終わりの行が中身より短いことがある
                    NodeValue::CodeBlock(code) if code.fenced && !quoted => {
                        let below = code.literal.trim_end_matches('\n').split('\n').count();
                        let filled = usize::from(!code.literal.trim().is_empty()) * below;
                        Some((at.start.line, at.end.line.max(at.start.line + filled)))
                    }
                    _ => None,
                }
            })
            .collect();
        found.sort_unstable();
        found
    }

    #[test]
    fn fences_close_only_with_the_same_mark_and_length() {
        use FenceLine::{Close, Inside, Open, Outside};
        for (body, expected) in [
            (
                "~~~~\n~~~\nx\n~~~~\ny",
                vec![Open(0), Inside, Inside, Close, Outside],
            ),
            (
                "~~~\n```\n~~~ x\n~~~~  \ny",
                vec![Open(0), Inside, Inside, Close, Outside],
            ),
            ("``` a`b\nx", vec![Outside, Outside]),
            (
                "```js\n    ```\n   ```\r\nx",
                vec![Open(0), Inside, Close, Outside],
            ),
            (
                "- A\n  ~~~\n  x\n- B",
                vec![Outside, Open(2), Inside, Outside],
            ),
            ("- A\n~~~\n- B\n~~~", vec![Outside, Open(0), Inside, Close]),
            (
                "- A\n  ~~~\n\n    x\n y",
                vec![Outside, Open(2), Inside, Inside, Outside],
            ),
            ("-\n\n  ~~~\nx", vec![Outside, Outside, Open(2), Inside]),
            ("1. - A\n     ~~~\n   B", vec![Outside, Open(5), Outside]),
            // 参照の定義は中身に数えられないので、定義だけの項目は、空行が 2 つ続くと終わる
            (
                "- [r]: /u\n\n    ~~~\n  - B",
                vec![Outside, Outside, Open(4), Inside],
            ),
            (
                "- [r]: /u\n\n\n    ~~~\n  - B",
                vec![Outside, Outside, Outside, Outside, Outside],
            ),
        ] {
            assert_eq!(lines_of(body, true), expected, "{body:?}");
        }
        assert_eq!(
            lines_of("- ~~~\n  x\n  ~~~", false),
            [Open(2), Inside, Close]
        );
        assert_eq!(
            lines_of("- ~~~\n  x\n  ~~~", true),
            [Outside, Outside, Open(2)]
        );
    }

    // 行の部品を並べた文書で、囲みの行が、読んだ木のコードの行と合う
    #[test]
    fn fences_match_the_parsed_tree() {
        let pieces = [
            "~~~",
            "~~~~",
            "```",
            "````",
            "~~~ js",
            "``` a`b",
            "  ~~~",
            "  ```",
            "   ~~~",
            "    ~~~",
            "      ~~~~",
            "\t~~~",
            "- ~~~",
            "  - ```",
            "1. ~~~",
            "- A",
            "  - B",
            "    - C",
            "1. D",
            "2. E",
            "   10) F",
            "- - G",
            "- 1. H",
            "-",
            "  -",
            "2.",
            "- #",
            "文",
            "  文",
            "    文",
            "",
            "",
            "",
            "# 題",
            "  ## 題",
            "---",
            "===",
            "- - -",
            "> 引",
            "  > 引",
            ">",
            "> # 題",
            "-\t~~~",
            "-      深",
            "| 表 |",
            "  | 表 |",
            "| - |",
            "  | - |",
            "a \\| b | c",
            ":- | -:",
            "- | 表 |",
            "<div>",
            "  <div>",
            "</div>",
            "<u>",
            "<u>字</u>",
            "<!-- 注",
            "  <!-- 注 -->",
            "注 -->",
            "<pre>",
            "字</pre>",
            "- <div>",
            "> <div>",
            "[r]: /u",
            "  [q]: /v",
            "- [r]: /u",
            "- - [r]: /u",
            "- [r]:",
        ];
        let mut seed: u32 = 7;
        let mut pick = |count: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as usize % count
        };
        let mut blocks = 0;
        for _ in 0..40_000 {
            let count = 2 + pick(8);
            let body: Vec<&str> = (0..count).map(|_| pieces[pick(pieces.len())]).collect();
            let body = body.join("\n");
            for literal in [false, true] {
                let lines = lines_of(&body, literal);
                let expected = fenced(&body, literal);
                blocks += expected.len();
                let opens: Vec<usize> = lines
                    .iter()
                    .zip(1..)
                    .filter(|(line, _)| matches!(line, FenceLine::Open(_)))
                    .map(|(_, at)| at)
                    .collect();
                let starts: Vec<usize> = expected.iter().map(|(start, _)| *start).collect();
                assert_eq!(opens, starts, "{literal} {body:?}");
                for (start, end) in expected {
                    let inside = lines[start..end]
                        .iter()
                        .all(|line| matches!(line, FenceLine::Inside | FenceLine::Close));
                    // 囲みのあとに続く空行は、どちらに入れてもよい
                    let mut after = lines.iter().zip(body.split('\n')).skip(end);
                    let next = after.find(|(_, text)| !text.is_empty());
                    let ends = next.is_none_or(|(line, _)| *line != FenceLine::Inside);
                    assert!(inside && ends, "{literal} {start}-{end} {lines:?} {body:?}");
                }
            }
        }
        assert!(blocks > 20_000, "{blocks}");
    }
}
