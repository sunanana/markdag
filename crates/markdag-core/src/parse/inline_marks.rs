// 本文の Markdown をどの記法まで AST にするかの設定と、その設定で足したインラインの記法の書き出し方 (印の要素名、数式の印の要素)。
// 読む記法を足したら、その書き出し方もここにそろえる。
use comrak::Options;
use comrak::nodes::NodeValue;

use super::html::escape_html;

/// 本文を AST にするときの設定。CommonMark に、表、取り消し (`~~`)、強調の印 (`==`)、挿入 (`++`)、下付き (`~`)、上付き (`^`)、
/// 数式 (`$` と `$$`) を足す。ほかの拡張 (タスクリスト、裸の URL のリンク、脚注など) と引用符の飾りは使わない
// タスクリストの拡張を使わないのは、`[ ]` と `[x]` を文字のまま AST に残し、タスクの規則の側で絵にするため。
// HTML は AST から自前で書くので書き出しの設定は使わないが、render.escaped_char_spans だけは解析にも効く
// (逃がした字が別のノードになり AST の形が変わる) ので既定の偽のままにする
pub(super) fn comrak_options() -> Options<'static> {
    let mut options = Options::default();
    let extension = &mut options.extension;
    extension.table = true;
    extension.strikethrough = true;
    extension.highlight = true;
    extension.insert = true;
    extension.subscript = true;
    extension.superscript = true;
    extension.math_dollars = true;
    options
}

/// 設定で足したインラインの印のうち、要素で包んで書くものの要素名。ほかのノードは None で、呼ぶ側が子だけを書くか自分で書く
/// (取り消し、強調、太字は呼ぶ側が書く)
pub(super) fn mark_tag(value: &NodeValue) -> Option<&'static str> {
    match value {
        NodeValue::Highlight => Some("mark"),
        NodeValue::Insert => Some("ins"),
        NodeValue::Subscript => Some("sub"),
        NodeValue::Superscript => Some("sup"),
        _ => None,
    }
}

/// 数式の印の要素。中身は区切りの `$` を除いた TeX
pub(super) fn render_math(literal: &str, display: bool) -> String {
    if display {
        format!(
            "<div class=\"mdag-math-block\">{}</div>",
            escape_html(literal)
        )
    } else {
        format!("<span class=\"mdag-math\">{}</span>", escape_html(literal))
    }
}

// PORT STATUS: confidence=high todos=0
