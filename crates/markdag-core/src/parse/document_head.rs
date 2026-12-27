// 文書の頭の frontmatter を 1 回だけ YAML として読み、そこから決まるもの (文書の値、markdag の文書か、本文の始まり) をそろえる。
// 行末の印の取り除きは frontmatter の行に触らないので、本文の始まりと行数は、印を取り除いたあとの文書にもそのまま使える
use indexmap::IndexMap;

use crate::model::locator::FRONTMATTER_CLOSE;
use crate::model::util::{JsValue, js_to_string};
use crate::parse::document::{DetailSource, FRONTMATTER, ProbeFrontmatterResult, read_frontmatter};
use crate::parse::icon_marks::icons_declared;
use crate::types::{OutlineNode, ParsedDocument};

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

// 詳細の出どころの行の番号を moved で替える。替えられないものがあれば None
fn move_quote(quote: &mut DetailSource, moved: impl Fn(u32) -> Option<u32> + Copy) -> Option<()> {
    for lines in &mut quote.lines {
        (lines.start, lines.end) = (moved(lines.start)?, moved(lines.end)?);
    }
    if quote.plain.contains(LINES_ATTRIBUTE) {
        quote.plain = with_moved_lines(&quote.plain, moved)?;
    }
    Some(())
}

/// 前に解析した文書 (known と quotes は known_source の結果) と本文が同じなら、本文を読み直さずに作った、source の解析の結果と
/// 詳細の出どころ。
/// 本文の読み方に frontmatter が効くのは、行数、markdag のキーの有無、title、markdag.icons の宣言だけで、行数はノードの持つ行の番号を
/// ずらすだけなので、残りと本文の文字が同じなら、ノードも行の番号のほかは同じになる。
/// 1 つでも違うか、markdag の文書でなければ None (文書の全体を読む)
pub(crate) fn parse_beside(
    source: &str,
    known_source: &str,
    known: &ParsedDocument,
    quotes: &[Option<DetailSource>],
) -> Option<(ParsedDocument, Vec<Option<DetailSource>>)> {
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
    if lines != known_lines {
        let shift = i64::try_from(lines).ok()? - i64::try_from(known_lines).ok()?;
        let moved = |line: u32| u32::try_from(i64::from(line) + shift).ok();
        for node in &mut nodes {
            move_lines(node, moved)?;
        }
        for quote in quotes.iter_mut().flatten() {
            move_quote(quote, moved)?;
        }
    }
    let parsed = ParsedDocument {
        nodes,
        frontmatter,
        extracted,
        task_icons: known.task_icons.clone(),
        features: known.features.clone(),
    };
    Some((parsed, quotes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::parse_with_block_tags;

    fn read(source: &str) -> (ParsedDocument, Vec<Option<DetailSource>>) {
        let read = parse_with_block_tags(source);
        (read.parsed, read.quotes)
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
        ];
        let sources: Vec<String> = heads
            .iter()
            .flat_map(|head| bodies.map(|body| format!("{head}{body}")))
            .collect();
        let whole: Vec<_> = sources.iter().map(|text| read(text)).collect();
        let mut reused = 0;
        for (source, expected) in sources.iter().zip(&whole) {
            for (known_source, known) in sources.iter().zip(&whole) {
                if let Some(found) = parse_beside(source, known_source, &known.0, &known.1) {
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
        let (known, quotes) = read(&known_source);
        let beside = |head: &str, body: &str| {
            let source = format!("---\n{head}\n---\n{body}");
            parse_beside(&source, &known_source, &known, &quotes).is_some()
        };
        assert!(beside("title: T\nmarkdag: {branches: [a]}", body));
        assert!(!beside("title: U\nmarkdag: {}", body));
        assert!(!beside("title: T\nmarkdag: {icons: {}}", body));
        assert!(!beside("title: T\nother: {}", body));
        assert!(beside("title: T\nmarkdag: {}\nother: 1", body));
        assert!(!beside("title: T\nmarkdag: [", body));
        assert!(!beside("title: T\nmarkdag: {}", "- a :star: %g\n- c\n"));

        // 書いた人の data-lines は、行がずれなければそのまま、ずれるなら見分けられないので読み直す
        let body = "- a\n\n    <p data-lines=\"1,2\">b</p>\n";
        let known_source = format!("---\nmarkdag: {{}}\n---\n{body}");
        let (known, quotes) = read(&known_source);
        let beside = |head: &str| {
            let source = format!("---\n{head}\n---\n{body}");
            parse_beside(&source, &known_source, &known, &quotes).is_some()
        };
        assert!(beside("markdag: {branches: [a]}"));
        assert!(!beside("markdag: {}\nother: 1"));
    }
}
