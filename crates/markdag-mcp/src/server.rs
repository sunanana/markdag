// MCP のツール (check_markdag、parse_markdag、diff_markdag、get_writing_guide) を持つサーバー。
// 入力は文書の文字列で、ファイルは読まない。markdag.types.$ref と markdag.icons.$ref の中身は types と icons の引数で受け、
// markdag.hooks.$ref は読まない (hooks-unresolved の info が入る)。検査と JSON の組み立ては CLI と共有の markdag_core::native を、
// 差分の文字と JSON は CLI と共有の markdag_core::diff を使う。
// 道具の説明文は AI のクライアントが読むので英語で書く。

use std::collections::BTreeMap;

use indexmap::IndexMap;
use markdag_core::diff::format::report;
use markdag_core::diff::types::DiffInput;
use markdag_core::model::model::format_diagnostics;
use markdag_core::model::util::{JsValue, js_json_stringify};
use markdag_core::native::{diagnose_with_icons, has_error, parse_and_model_with_icons};
use markdag_core::parse::parse_yaml;
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig};
use rmcp::{ErrorData, ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Map, Value, json};

const WRITING_GUIDE: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../docs/writing-guide.md"
));

const INSTRUCTIONS: &str = "markdag turns a Markdown outline into a DAG diagram. \
Read get_writing_guide before writing a document, then run check_markdag on the full document text and fix every error. \
Use diff_markdag to see what changed between two versions of a document. \
Files referenced by markdag.types.$ref are not read by this server: pass their contents in the `types` argument. \
Files referenced by markdag.icons.$ref are not read either: pass their contents in the `icons` argument. \
Hook modules (markdag.hooks.$ref) are never loaded here, so a hooks-unresolved info is expected when a document declares hooks.";

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DocumentArgs {
    /// The whole markdag document (Markdown with optional YAML frontmatter), not a file path.
    pub source: String,
    /// Contents of the files listed in markdag.types.$ref. Each key is the $ref string exactly as written in the frontmatter
    /// (e.g. "./types.yaml"); each value is that file's content, either as a JSON object or as the YAML text.
    /// null means the file could not be read. A $ref missing here is reported as types-unresolved.
    #[serde(default)]
    pub types: Option<Map<String, Value>>,
    /// Contents of the files listed in markdag.icons.$ref. Each key is the $ref string exactly as written in the frontmatter
    /// (e.g. "./icons.yaml"); each value is that file's content, either as a JSON object or as the YAML text.
    /// null means the file could not be read. A $ref missing here is reported as icons-unresolved.
    #[serde(default)]
    pub icons: Option<Map<String, Value>>,
}

#[derive(Debug, Deserialize, JsonSchema)]
pub struct DiffArgs {
    /// The earlier version of the document.
    pub base: DiffDocument,
    /// The later version of the document.
    pub next: DiffDocument,
    /// true returns the full diff as JSON instead of the text. It is long: it also lists the unchanged parts of each
    /// changed node and the ids of every matched node. Default: false.
    #[serde(default)]
    pub json: bool,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[schemars(inline)]
pub struct DiffDocument {
    /// The whole markdag document (Markdown with optional YAML frontmatter), not a file path.
    pub source: String,
    /// Contents of the files listed in markdag.types.$ref, in the same form as the `types` argument of check_markdag.
    #[serde(default)]
    pub types: Option<Map<String, Value>>,
    /// Contents of the files listed in markdag.icons.$ref, in the same form as the `icons` argument of check_markdag.
    #[serde(default)]
    pub icons: Option<Map<String, Value>>,
    /// SVG text of the logos written as relative paths in markdag.icons. Each key is the path exactly as written
    /// (e.g. "./logo.svg"). A logo is compared only when both versions pass it; null means the file could not be read.
    #[serde(default)]
    pub logos: Option<BTreeMap<String, Option<String>>>,
}

#[derive(Debug, Clone)]
pub struct MarkdagServer {
    tool_router: ToolRouter<Self>,
}

impl MarkdagServer {
    pub fn new() -> Self {
        Self {
            tool_router: Self::tool_router(),
        }
    }
}

impl Default for MarkdagServer {
    fn default() -> Self {
        Self::new()
    }
}

#[tool_router]
impl MarkdagServer {
    #[tool(
        description = "Check a markdag document and list its diagnostics (the same checks as `markdag check` and the renderer). \
Returns structured content { diagnostics: [{ severity: \"error\" | \"warning\" | \"info\", code, message, at: { line, column, length } | null, hint }], hasError } \
and a text rendering with one diagnostic per line (\"no diagnostics\" when clean). \
Positions are 1-based within the source. Fix every error; warnings mean a setting was ignored. \
Pass the contents of markdag.types.$ref and markdag.icons.$ref files in `types` and `icons`; this tool does not read files."
    )]
    async fn check_markdag(
        &self,
        Parameters(args): Parameters<DocumentArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let types = ref_argument("types", args.types.unwrap_or_default())?;
        let icons = icons_argument(args.icons)?;
        let diagnostics = diagnose_with_icons(&args.source, types, icons);
        let text = format_diagnostics(&diagnostics);
        let structured = json!({
            "diagnostics": serde_json::to_value(&diagnostics).map_err(internal)?,
            "hasError": has_error(&diagnostics),
        });
        let mut result = CallToolResult::structured(structured);
        result.content = vec![ContentBlock::text(if text.is_empty() {
            "no diagnostics".to_string()
        } else {
            text
        })];
        Ok(result)
    }

    #[tool(
        description = "Parse a markdag document and return its outline as JSON, the same shape as `markdag parse --json`: \
{ parsed: { nodes, frontmatter, extracted, taskIcons, styleUrls }, model: { relations, groups, groupsOf, tagsOf, diagnostics, ... } }. \
Each node has id, parent, depth, html, refText (the name relations match exactly: the first line without inline decoration, raw HTML kept as written; empty when the first line of a list item is empty), refId ($id), groups, tags, task, details and lines. \
A tag value written as [text](URL), or as a bare URL, has its target in tags[].links ({ index, href, title?, written? }), and values holds the text. \
groupsOf and tagsOf are arrays of [nodeId, value] pairs. \
model.icons (present when the resolved table has an alias or a color other than the default) is the resolved alias table, including the aliases from files passed in `icons`."
    )]
    async fn parse_markdag(
        &self,
        Parameters(args): Parameters<DocumentArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let types = ref_argument("types", args.types.unwrap_or_default())?;
        let icons = icons_argument(args.icons)?;
        let json = js_json_stringify(&parse_and_model_with_icons(&args.source, types, icons));
        let value: Value = serde_json::from_str(&json).map_err(internal)?;
        Ok(CallToolResult::structured(value))
    }

    #[tool(
        description = "Compare two versions of a markdag document and list what changed in the diagram and its settings (the same output as `markdag diff`). \
Nodes are matched by $id, then by name, then by how similar their text is, so a node that was moved or renamed is reported as such instead of removed and added, and a node that only got another number because of a line added above it is not listed. \
A node whose new name is not similar to the earlier one (`Login` renamed to `Authentication`, for example), or that was changed a lot while it moved, can be listed as removed and added, also in a small document; to be sure that a node is matched, give it the same $id in both versions. \
In a large document, a node that was moved or changed can also be listed as removed and added; the last line then says so. \
The text has the counts first, then one entry per difference: added, removed, changed and moved nodes with their line numbers in the source, \
the changed fields (name, task, details, tags, groups, milestone, $id, logos), relations, frontmatter values, and new or resolved diagnostics. \
{+...+} marks inserted text and [-...-] deleted text. The labels are in Japanese; a line saying only 差分はありません means there is no difference. \
Returns only the text by default. With `json: true` it returns only { diff, visible }, the same content as `markdag diff --json`; ask for it when you need node ids or the parts of each change. \
This tool does not read files: pass the contents of the $ref files and the SVG logos of each version in `types`, `icons` and `logos`."
    )]
    async fn diff_markdag(
        &self,
        Parameters(args): Parameters<DiffArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        let (base, next) = (
            diff_input("base", args.base)?,
            diff_input("next", args.next)?,
        );
        let written = report(&base, &next, args.json);
        if !args.json {
            return Ok(CallToolResult::success(vec![ContentBlock::text(written)]));
        }
        let value: Value = serde_json::from_str(&written).map_err(internal)?;
        Ok(CallToolResult::structured(value))
    }

    #[tool(
        description = "Return the markdag writing guide (Markdown): the notation for nodes, relations, groups, tags, tasks and frontmatter options. \
Read it before writing or editing a markdag document."
    )]
    async fn get_writing_guide(&self) -> CallToolResult {
        CallToolResult::success(vec![ContentBlock::text(WRITING_GUIDE)])
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for MarkdagServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("markdag", markdag_core::VERSION))
            .with_instructions(INSTRUCTIONS)
    }
}

// types と icons の引数を build_model の形にする。文字列の値は YAML の本文として読み (読めなければ null で types-unresolved / icons-unresolved)、
// それ以外の値は JSON の値のまま使う。name は誤りの知らせに出す引数の名前
fn ref_argument(
    name: &str,
    files: Map<String, Value>,
) -> Result<IndexMap<String, JsValue>, ErrorData> {
    let mut resolved = IndexMap::new();
    for (reference, value) in files {
        let value = match value {
            Value::String(text) => parse_yaml(&text).unwrap_or(JsValue::Null),
            other => serde_json::from_value(other).map_err(|error| {
                ErrorData::invalid_params(format!("{name}[\"{reference}\"]: {error}"), None)
            })?,
        };
        resolved.insert(reference, value);
    }
    Ok(resolved)
}

// icons は渡さなかったこと (None) をそのまま core に伝える。どちらでも icons.$ref のある文書は icons-unresolved になる
fn icons_argument(
    icons: Option<Map<String, Value>>,
) -> Result<Option<IndexMap<String, JsValue>>, ErrorData> {
    icons.map(|files| ref_argument("icons", files)).transpose()
}

// 比べるドキュメント 1 つ分の引数を core の入力にする。side は誤りの知らせに出す引数の名前
fn diff_input(side: &str, document: DiffDocument) -> Result<DiffInput, ErrorData> {
    let files = |name: &str, files: Option<Map<String, Value>>| {
        files
            .map(|files| ref_argument(&format!("{side}.{name}"), files))
            .transpose()
    };
    let logos = document.logos.map(|logos| {
        let given = logos.into_iter();
        given.filter_map(|(path, svg)| Some((path, svg?))).collect()
    });
    Ok(DiffInput {
        source: document.source,
        types: files("types", document.types)?,
        icons: files("icons", document.icons)?,
        logos,
    })
}

fn internal(error: serde_json::Error) -> ErrorData {
    ErrorData::internal_error(error.to_string(), None)
}
