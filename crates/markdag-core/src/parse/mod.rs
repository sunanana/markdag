// 解析の層。Markdown の原文を、行の前処理 (タスクの印、タグ、グループ、$id) と AST からのアウトラインの組み立てで
// ノードの木 (ParsedDocument) にする。
mod bom;
mod columns;
mod definitions;
mod document;
mod document_head;
mod fences;
mod html;
mod icon_marks;
mod inline_marks;
mod last_mark;
mod leaves;
mod line_starts;
mod linked_marks;
mod mark_lines;
mod notes;
mod outline;
mod tag_links;
pub mod task;
mod task_marks;
mod tree_rules;
mod written_body;

pub use bom::split_bom;
pub(crate) use definitions::definition_lines;
pub(crate) use document::{
    CLOSES_P, DetailSource, HEADINGS, ParseWithBlockTagsResult, RAW_TEXT_ELEMENTS,
    RC_DATA_ELEMENTS, SetAsideNode, VOID_ELEMENTS, body_icon_marks, char_ref, counted_lines,
    decode_attribute_refs, decode_char_refs, is_mark_line, merge_tags, nameless_content, parse_tag,
    parse_with_block_tags, quoted_content, trailing_marks, url_link, written_link,
};
pub use document::{parse_document, parse_yaml, replace_leading_mark};
pub(crate) use document_head::{Beside, Known, parse_beside};
pub(crate) use fences::{FenceLine, Fences};
pub(crate) use html::normalize_link;
pub(crate) use icon_marks::{ICON_ATTRIBUTE, ICON_CLASS, IconMark};
pub(crate) use leaves::{Leaf, LeafKind, LeafLink};
pub use notes::body_diagnostics;
pub(crate) use outline::{
    BlockTag, LeadingBlock, LineBlock, Marker, RawHtml, Wrapper, WrittenHead, continues_text,
    entity_text, is_only_comments, joins_above, leading_block, line_block, raw_html_in,
};
pub(crate) use tree_rules::{Branch, blank_only_child, is_wrapper, lift_children, root_of};
pub(crate) use written_body::{
    WrittenBlock, WrittenBody, WrittenDefinition, WrittenKind, label_length, written_body,
};
