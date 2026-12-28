// 文書の頭の frontmatter を 1 回だけ YAML として読み、そこから決まるもの (文書の値、markdag の文書か、本文の始まり) をそろえる。
// 行末の印の取り除きは frontmatter の行に触らないので、本文の始まりと行数は、印を取り除いたあとの文書にもそのまま使える
use indexmap::IndexMap;

use crate::model::locator::FRONTMATTER_CLOSE;
use crate::model::util::{JsValue, js_to_string};
use crate::parse::document::{
    DetailSource, FRONTMATTER, ProbeFrontmatterResult, SetAsideNode, read_frontmatter,
};
use crate::parse::icon_marks::icons_declared;
use crate::parse::leaves::Leaf;
use crate::parse::outline::{Wrapper, WrittenHead};
use crate::types::{LineRange, OutlineNode, ParsedDocument};

pub(super) struct DocumentHead {
    pub(super) probe: ProbeFrontmatterResult,
    /// 本文の始まりのバイト位置。frontmatter がないか読めなければ、文書の全体が本文なので 0
    pub(super) offset: usize,
    /// 本文の行番号に足す行数
    pub(super) lines: usize,
}

/// frontmatter は「キー: 値」の形でない文書もある (一覧や文字列だけ)。形が違うことの診断は model 層が出すので、
/// ここでは抽出をしない判断にだけ使う。markdag の指定はすべて markdag キーの下にあるので、そのキーの有無で決まる
pub(super) fn read_head(source: &str) -> DocumentHead {
    let (value, offset, lines) = match read_frontmatter(source) {
        Some(info) => (info.value, info.offset, info.lines),
        None => (JsValue::Null, 0, 0),
    };
    // 規則 2.1: `probe.frontmatter ?? {}`。読めなかった文書と、YAML が空 (null) の文書は空の写像
    let frontmatter = match value {
        JsValue::Null | JsValue::Undefined => JsValue::Object(IndexMap::new()),
        value => value,
    };
    // 規則 2.1: `'markdag' in frontmatter` は写像のキーの有無 (値が null でも「ある」)
    let extracted = matches!(&frontmatter, JsValue::Object(map) if map.contains_key("markdag"));
    DocumentHead {
        probe: ProbeFrontmatterResult {
            frontmatter,
            extracted,
        },
        offset,
        lines,
    }
}

// 頭の frontmatter の行数と、本文の文字。印の取り除きと YAML の読み取りが、同じ行を本文の始まりと見る文書だけ
fn split_body(source: &str) -> Option<(usize, &str)> {
    let end = FRONTMATTER.find(source)?.end();
    let (head, body) = source.split_at_checked(end)?;
    let is_same = FRONTMATTER_CLOSE.find(source)?.end() == end;
    is_same.then(|| (head.matches('\n').count(), body))
}

// 書き出した HTML の、原文の行の範囲 (`始まり,終わり"` が続く)。文字と属性の値の `"` は文字参照になるので、
// 書いた人の HTML にこの属性がなければ、HTML の層が付けたものだけが当たる
const LINES_ATTRIBUTE: &str = " data-lines=\"";
const LINES_NAME: &str = "data-lines";

// html の行の範囲の番号を moved で替えたもの
fn with_moved_lines(html: &str, moved: impl Fn(u32) -> Option<u32>) -> Option<String> {
    let mut parts = html.split(LINES_ATTRIBUTE);
    let mut written = parts.next()?.to_string();
    for part in parts {
        let (range, rest) = part.split_once('"')?;
        let (start, end) = range.split_once(',')?;
        let [start, end] = [start, end].map(|line| line.parse().ok().and_then(&moved));
        written += &format!("{LINES_ATTRIBUTE}{},{}\"{rest}", start?, end?);
    }
    Some(written)
}

// ノードの持つ行の番号を moved で替える。替えられないものがあれば None
fn move_lines(node: &mut OutlineNode, moved: impl Fn(u32) -> Option<u32> + Copy) -> Option<()> {
    if let Some(lines) = &mut node.lines {
        (lines.start, lines.end) = (moved(lines.start)?, moved(lines.end)?);
    }
    if let Some(task) = &mut node.task {
        task.line = moved(task.line)?;
    }
    for tag in &mut node.tags {
        tag.at.line = moved(tag.at.line)?;
    }
    for html in std::iter::once(&mut node.html).chain(&mut node.details) {
        if html.contains(LINES_ATTRIBUTE) {
            *html = with_moved_lines(html, moved)?;
        }
    }
    Some(())
}

// 引用の行の範囲を moved で替える。替えられないものがあれば None
fn move_ranges(ranges: &mut [LineRange], moved: impl Fn(u32) -> Option<u32>) -> Option<()> {
    for lines in ranges {
        (lines.start, lines.end) = (moved(lines.start)?, moved(lines.end)?);
    }
    Some(())
}

// 詳細の出どころの行の番号を moved で替える。替えられないものがあれば None
fn move_quote(quote: &mut DetailSource, moved: impl Fn(u32) -> Option<u32> + Copy) -> Option<()> {
    move_ranges(&mut quote.lines, moved)?;
    if quote.plain.contains(LINES_ATTRIBUTE) {
        quote.plain = with_moved_lines(&quote.plain, moved)?;
    }
    Some(())
}

// 1 行目の書かれ方の行の番号を moved で替える。替えられないものがあれば None
fn move_head(head: &mut WrittenHead, moved: impl Fn(u32) -> Option<u32> + Copy) -> Option<()> {
    let marker = head.marker.iter_mut().map(|marker| &mut marker.line);
    let mark = head.task_mark.iter_mut().map(|mark| &mut mark.line);
    let name = head.name_line.iter_mut().chain(&mut head.name_end);
    let content = head.text_end.iter_mut().chain(&mut head.body_end);
    for line in marker.chain(mark).chain(name).chain(content) {
        *line = moved(*line)?;
    }
    Some(())
}

// 図に出さなかった包みの行の番号を moved で替える。替えられないものがあれば None
fn move_wrapper(wrapper: &mut Wrapper, moved: impl Fn(u32) -> Option<u32> + Copy) -> Option<()> {
    let lines = wrapper.lines.iter_mut();
    let marker = wrapper.marker.iter_mut().map(|marker| &mut marker.line);
    for line in lines
        .flat_map(|lines| [&mut lines.start, &mut lines.end])
        .chain(marker)
    {
        *line = moved(*line)?;
    }
    Some(())
}

/// 解析の結果のうち、行の番号を持つもの
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Beside {
    pub(crate) parsed: ParsedDocument,
    pub(crate) quotes: Vec<Option<DetailSource>>,
    pub(crate) editable_quotes: Vec<Vec<LineRange>>,
    pub(crate) heads: Vec<WrittenHead>,
    pub(crate) wrappers: Vec<Wrapper>,
    pub(crate) before_heading: Vec<SetAsideNode>,
    pub(crate) leaves: Vec<Leaf>,
}

/// 前に解析した文書の結果のうち、行の番号を持つもの
#[derive(Clone, Copy)]
pub(crate) struct Known<'k> {
    pub(crate) parsed: &'k ParsedDocument,
    pub(crate) quotes: &'k [Option<DetailSource>],
    pub(crate) editable_quotes: &'k [Vec<LineRange>],
    pub(crate) heads: &'k [WrittenHead],
    pub(crate) wrappers: &'k [Wrapper],
    pub(crate) before_heading: &'k [SetAsideNode],
    pub(crate) leaves: &'k [Leaf],
}

/// 前に解析した文書 (known は known_source の結果) と本文が同じなら、本文を読み直さずに作った、source の結果。
/// 本文の読み方に frontmatter が効くのは、行数、markdag のキーの有無、title、markdag.icons の宣言だけで、行数はノードの持つ行の番号を
/// ずらすだけなので、残りと本文の文字が同じなら、ノードも行の番号のほかは同じになる。
/// 1 つでも違うか、markdag の文書でなければ None (文書の全体を読む)
pub(crate) fn parse_beside(source: &str, known_source: &str, known: Known<'_>) -> Option<Beside> {
    let Known {
        parsed: known,
        quotes,
        editable_quotes,
        heads,
        wrappers,
        before_heading,
        leaves,
    } = known;
    if !known.extracted {
        return None;
    }
    let ((lines, body), (known_lines, known_body)) =
        (split_body(source)?, split_body(known_source)?);
    if body != known_body || (lines != known_lines && body.contains(LINES_NAME)) {
        return None;
    }
    let ProbeFrontmatterResult {
        frontmatter,
        extracted,
    } = read_head(source).probe;
    let title = |frontmatter: &JsValue| match frontmatter {
        JsValue::Object(map) => map.get("title").cloned(),
        _ => None,
    };
    // title はルートの内容になるので、行がずれるなら、本文と同じく書いた人の data-lines を持たないものだけ
    let has_lines = |title: Option<JsValue>| {
        title.is_some_and(|title| js_to_string(&title).contains(LINES_NAME))
    };
    let is_same = extracted
        && title(&frontmatter) == title(&known.frontmatter)
        && (lines == known_lines || !has_lines(title(&frontmatter)))
        && icons_declared(Some(&frontmatter)) == icons_declared(Some(&known.frontmatter));
    if !is_same {
        return None;
    }
    let mut nodes = known.nodes.clone();
    let mut quotes = quotes.to_vec();
    let mut editable_quotes = editable_quotes.to_vec();
    let mut heads = heads.to_vec();
    let mut wrappers = wrappers.to_vec();
    let mut before_heading = before_heading.to_vec();
    let mut leaves = leaves.to_vec();
    if lines != known_lines {
        let shift = i64::try_from(lines).ok()? - i64::try_from(known_lines).ok()?;
        let moved = |line: u32| u32::try_from(i64::from(line) + shift).ok();
        for node in &mut nodes {
            move_lines(node, moved)?;
        }
        for quote in quotes.iter_mut().flatten() {
            move_quote(quote, moved)?;
        }
        for ranges in &mut editable_quotes {
            move_ranges(ranges, moved)?;
        }
        for head in &mut heads {
            move_head(head, moved)?;
        }
        for wrapper in &mut wrappers {
            move_wrapper(wrapper, moved)?;
        }
        for aside in &mut before_heading {
            move_lines(&mut aside.node, moved)?;
            move_head(&mut aside.head, moved)?;
        }
        for leaf in &mut leaves {
            leaf.lines = moved(leaf.lines.start)?..moved(leaf.lines.end)?;
        }
    }
    let parsed = ParsedDocument {
        nodes,
        frontmatter,
        extracted,
        task_icons: known.task_icons.clone(),
        features: known.features.clone(),
    };
    Some(Beside {
        parsed,
        quotes,
        editable_quotes,
        heads,
        wrappers,
        before_heading,
        leaves,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::parse_with_block_tags;

    fn read(source: &str) -> Beside {
        let read = parse_with_block_tags(source);
        Beside {
            parsed: read.parsed,
            quotes: read.quotes,
            editable_quotes: read.editable_quotes,
            heads: read.heads,
            wrappers: read.wrappers,
            before_heading: read.before_heading,
            leaves: read.leaves,
        }
    }

    fn beside(source: &str, known_source: &str, known: &Beside) -> Option<Beside> {
        let known = Known {
            parsed: &known.parsed,
            quotes: &known.quotes,
            editable_quotes: &known.editable_quotes,
            heads: &known.heads,
            wrappers: &known.wrappers,
            before_heading: &known.before_heading,
            leaves: &known.leaves,
        };
        parse_beside(source, known_source, known)
    }

    // 頭と本文の組をすべての相手と比べる。使い回した結果は、いつも文書の全体を読んだ結果と同じになる
    #[test]
    fn parse_beside_is_the_same_as_reading_the_whole_document() {
        let heads = [
            "",
            "---\n---\n",
            "---\nmarkdag: {}\n---\n",
            "---\nmarkdag:\n    branches: [a]\n---\n",
            "---\nmarkdag:\n    branches: [b]\n---\n",
            "---\r\nmarkdag:\r\n    branches: [b]\r\n---\r\n",
            "---\nmarkdag:\n    icons: {}\n---\n",
            "---\ntitle: T\nmarkdag: {}\n---\n",
            "---\ntitle: U\nmarkdag: {}\n---\n",
            "---\ntitle: 1\nmarkdag: {}\n---\n",
            "---\ntitle: \"1\"\nmarkdag: {}\n---\n",
            "---\ntitle: T\nother: {}\n---\n",
            // title はルートの内容になるので、書いた人の data-lines を持ちうる
            "---\ntitle: '<span data-lines=\"1,2\">T</span>'\nmarkdag: {}\n---\n",
            "---\ntitle: '<span data-lines=\"1,2\">T</span>'\nmarkdag:\n    branches: [a]\n---\n",
            "---\ntitle: \"<span data\\x2dlines=\\\"1,2\\\">T</span>\"\nmarkdag: {}\n---\n",
            "---\ntitle: \"<span data\\x2dlines=\\\"1,2\\\">T</span>\"\nmarkdag:\n    branches: [a]\n---\n",
            "---\ntitle: ['<b data-lines=\"3,4\">T</b>']\nmarkdag: {}\n---\n",
            "---\ntitle: ['<b data-lines=\"3,4\">T</b>']\nmarkdag:\n    branches: [a]\n---\n",
            "---\nmarkdag: [\nother: 1\n---\n",
            "---\nmarkdag: {}\nother: 1\n --- \n---\n",
        ];
        let bodies = [
            "# %g\n> q\n\n- a\n",
            "",
            "- a %g #k:v $x\n- b\n",
            "- [X] a %g\n    - :star: b\n\n    > 詳細\n",
            "# a\n\n- b\n",
            "a\n---\n- b\n",
            "---\n- a\n---\n",
            "```\n- a\n---\n```\n- b\n",
            "- a\n\n    | x | y |\n    |---|---|\n    | 1 | 2 |\n\n    > 詳細 &quot; data-lines\n    >\n    > 続き\n- [/] b #k:v #m:w\n\n    ```js\n    1\n    ```\n\n1. c\n\n    続き\n",
            "- a\n\n    <div data-lines=\"1,2\">b</div>\n\n    続き\n",
            "- a\n\n    <p>続き</p>\n\n    ![data-line](x.png \"y\")\n\n    - b\n\n        > c\n",
            "-\n  設計\n- [x]: /here\n  [/] b\n- 1. [-] c [d][x]\n",
            "- [x]: /here\n  - - a\n    - b\n\n##\n\n- c\n",
            "- [ ] a #k:v\n  - - b\n\n![i](i.png)\n\n# c\n\n- d\n  - -\n",
            "- 1. a\n\n  > 詳細\n続き\n\n  段落\n\n      > コード\n\n# c\n\n> 見出しの詳細\n",
        ];
        let sources: Vec<String> = heads
            .iter()
            .flat_map(|head| bodies.map(|body| format!("{head}{body}")))
            .collect();
        let whole: Vec<_> = sources.iter().map(|text| read(text)).collect();
        let mut reused = 0;
        for (source, expected) in sources.iter().zip(&whole) {
            for (known_source, known) in sources.iter().zip(&whole) {
                if let Some(found) = beside(source, known_source, known) {
                    assert_eq!(found, *expected, "{source:?} を {known_source:?} から");
                    reused += usize::from(source != known_source);
                }
            }
        }
        assert!(reused > 150, "{reused}");
    }

    // 頭のうち、本文の読み方に効くものが 1 つでも違えば使い回さない
    #[test]
    fn parse_beside_refuses_a_head_that_changes_the_body() {
        let body = "- a :star: %g\n- b\n";
        let known_source = format!("---\ntitle: T\nmarkdag: {{}}\n---\n{body}");
        let known = read(&known_source);
        let reads = |head: &str, body: &str| {
            let source = format!("---\n{head}\n---\n{body}");
            beside(&source, &known_source, &known).is_some()
        };
        assert!(reads("title: T\nmarkdag: {branches: [a]}", body));
        assert!(!reads("title: U\nmarkdag: {}", body));
        assert!(!reads("title: T\nmarkdag: {icons: {}}", body));
        assert!(!reads("title: T\nother: {}", body));
        assert!(reads("title: T\nmarkdag: {}\nother: 1", body));
        assert!(!reads("title: T\nmarkdag: [", body));
        assert!(!reads("title: T\nmarkdag: {}", "- a :star: %g\n- c\n"));

        // 書いた人の data-lines は、行がずれなければそのまま、ずれるなら見分けられないので読み直す
        let body = "- a\n\n    <p data-lines=\"1,2\">b</p>\n";
        let known_source = format!("---\nmarkdag: {{}}\n---\n{body}");
        let known = read(&known_source);
        let reads = |head: &str| {
            let source = format!("---\n{head}\n---\n{body}");
            beside(&source, &known_source, &known).is_some()
        };
        assert!(reads("markdag: {branches: [a]}"));
        assert!(!reads("markdag: {}\nother: 1"));
    }
}
