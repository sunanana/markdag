// JS と Rust の境界。wasm-bindgen を使わず、`extern "C"` の関数と線形メモリだけで受け渡す。
// 入出力は UTF-8 の JSON のバイト列。JS 側の境界のレイヤーが mdag_alloc で場所を取って書き込み、
// 返された (ptr, len) を読んでから mdag_free で返す。Rust から JS を呼ぶ import は持たない。
// 生ポインタを扱うのでこの crate だけ unsafe を許す (中核の crate は forbid)。
//
// JSON の契約は設計文書 (b) の表: 入力は関数ごとの引数をまとめたオブジェクト、出力は `{ "ok": 値 }` か
// `{ "error": { "code", "message" } }`。Map は配列の組、有限でない数は `$number` の印 (中核の crate の serde のまま)。
// panic は wasm32 では unwind しないので trap になる。文面は set_hook で静的な緩衝に書き、JS が trap のあと
// mdag_last_panic で読んでからインスタンスを作り直す。呼び出しの間に持つ状態はこの緩衝だけ。
#![deny(unsafe_op_in_unsafe_fn)]

use std::sync::{Mutex, Once};

use indexmap::IndexMap;
use markdag_core::diff::diff_documents;
use markdag_core::diff::types::{CountedDiff, DiffInput, DiffVisibility};
use markdag_core::diff::visible::visible_diff;
use markdag_core::edit::{edit_source, inspect_node};
use markdag_core::layout::frames::{Frame, compute_frames};
use markdag_core::layout::layout::LayoutOptions;
use markdag_core::layout::pipeline::{layout_document_with_routing, route_document};
use markdag_core::layout::project::{VisibleGraph, project};
use markdag_core::layout::routing::RoutingInput;
use markdag_core::model::model::{ModelOptions, build_model};
use markdag_core::model::schema::check_frontmatter;
use markdag_core::model::tags::{suggest_tag_keys, suggest_tag_values};
use markdag_core::model::util::{JsValue, marked_map};
use markdag_core::parse::task::{next_task_mark, toggle_task};
use markdag_core::parse::{parse_document, replace_leading_mark};
use markdag_core::standalone::{
    StandaloneError, StandaloneOptions, StandaloneRuntime, render_standalone_page,
};
use markdag_core::types::{
    EditOp, GraphModel, GroupDef, HookSpec, LayoutError, LayoutInput, NodeTarget, OutlineNode,
    ParsedDocument, Rect, TagKeyDef, TaskIcons, TaskMark, TaskState,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// 戻り値の詰め方: 上位 32 bit が ptr、下位 32 bit が len
fn pack(ptr: usize, len: usize) -> u64 {
    ((ptr as u64) << 32) | (len as u64)
}

/// バイト列を線形メモリに置いたまま JS に渡す。JS が読み終えたら mdag_free で返す
fn hand_over(bytes: Vec<u8>) -> u64 {
    let boxed = bytes.into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8 as usize;
    pack(ptr, len)
}

/// JS が書き込む場所を len バイト確保して先頭を返す。読み終えたら mdag_free で返すこと
#[unsafe(no_mangle)]
pub extern "C" fn mdag_alloc(len: usize) -> *mut u8 {
    // 各呼び出しで最初に走る export なので、ここで panic しても文面が残るように hook を先に入れる
    install_panic_hook();
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

/// mdag_alloc で取った場所か、戻り値として渡された (ptr, len) を返す。len は取ったときと同じ値
///
/// # Safety
/// ptr と len は mdag_alloc か戻り値の (ptr, len) のままで、まだ返していないこと
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mdag_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    // SAFETY: ptr と len は mdag_alloc か hand_over が渡したもので、それ以降は触っていない
    unsafe { drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len))) };
}

/// 疎通の確認。引数が渡り、値が返ることだけを見る
#[unsafe(no_mangle)]
pub extern "C" fn mdag_ping(n: u32) -> u32 {
    n.wrapping_add(1)
}

/// 中核の crate の版を UTF-8 で返す
#[unsafe(no_mangle)]
pub extern "C" fn mdag_version() -> u64 {
    hand_over(markdag_core::VERSION.as_bytes().to_vec())
}

/// 受け取ったバイト列をそのまま写して返す。境界のレイヤーの往復 (書く、呼ぶ、読む、返す) の確認用
///
/// # Safety
/// ptr と len は JS が mdag_alloc で取って書き込んだ範囲であること
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mdag_echo(ptr: *const u8, len: usize) -> u64 {
    // SAFETY: ptr と len は JS が mdag_alloc で取って書き込んだ範囲
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    hand_over(input.to_vec())
}

// ---- panic の文面 ----

// 最後の panic の文面。wasm32 はスレッドを持たないので Mutex は取り合わない。
// trap のあとインスタンスは作り直されるので、書くのは 1 インスタンスにつき高々 1 回
static LAST_PANIC: Mutex<Option<String>> = Mutex::new(None);
static HOOK: Once = Once::new();

fn install_panic_hook() {
    HOOK.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            // 文面の組み立ての中で再び panic しても trap になるだけなので、try_lock で取れなければ諦める
            if let Ok(mut slot) = LAST_PANIC.try_lock() {
                *slot = Some(info.to_string());
            }
        }));
    });
}

/// 最後の panic の文面 (UTF-8) の (ptr, len)。静的な緩衝を指すので **JS は mdag_free を呼ばない**。
/// panic がまだなければ len は 0
#[unsafe(no_mangle)]
pub extern "C" fn mdag_last_panic() -> u64 {
    match LAST_PANIC.try_lock() {
        Ok(slot) => match slot.as_deref() {
            Some(text) => pack(text.as_ptr() as usize, text.len()),
            None => 0,
        },
        Err(_) => 0,
    }
}

/// 境界の試験だけで使う、必ず panic する関数。`--features test-panic` のビルドにだけ入り、配布物には入らない
///
/// # Safety
/// ptr と len は JS が mdag_alloc で取って書き込んだ範囲であること
#[cfg(feature = "test-panic")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mdag_test_panic(ptr: *const u8, len: usize) -> u64 {
    install_panic_hook();
    // SAFETY: ptr と len は JS が mdag_alloc で取って書き込んだ範囲
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    panic!("test-panic: {}", String::from_utf8_lossy(input));
}

// ---- JSON の封筒 ----

/// 出力の error の欄。code は境界の誤りの種類 (中核の診断の code とは別の名前空間)
struct BoundaryError {
    code: &'static str,
    message: String,
}

impl BoundaryError {
    fn invalid_input(error: serde_json::Error) -> Self {
        BoundaryError {
            code: "invalid-input",
            message: error.to_string(),
        }
    }
}

impl From<LayoutError> for BoundaryError {
    fn from(error: LayoutError) -> Self {
        BoundaryError {
            code: "layout-error",
            message: error.message,
        }
    }
}

impl From<StandaloneError> for BoundaryError {
    fn from(error: StandaloneError) -> Self {
        BoundaryError {
            code: "standalone-error",
            message: error.message,
        }
    }
}

fn error_bytes(error: &BoundaryError) -> Vec<u8> {
    use serde_json::{Map, Value};
    let mut body = Map::new();
    body.insert("code".to_string(), Value::String(error.code.to_string()));
    body.insert("message".to_string(), Value::String(error.message.clone()));
    let mut envelope = Map::new();
    envelope.insert("error".to_string(), Value::Object(body));
    // Value の Display は失敗しないので、書けない場合の分岐を作らない
    Value::Object(envelope).to_string().into_bytes()
}

// `{"ok":` と `}` の間に値を直接書く (serde_json::Value を経ない)
fn ok_bytes<T: Serialize>(value: &T) -> Result<Vec<u8>, BoundaryError> {
    let mut out = Vec::from(&b"{\"ok\":"[..]);
    serde_json::to_writer(&mut out, value).map_err(|error| BoundaryError {
        code: "output",
        message: error.to_string(),
    })?;
    out.push(b'}');
    Ok(out)
}

/// 入力の JSON を I に読み、run の結果を封筒に入れて返す。各 mdag_<name> はこれを 1 回呼ぶだけ
///
/// # Safety
/// ptr と len は JS が mdag_alloc で取って書き込んだ範囲であること
unsafe fn call<I, O, F>(ptr: *const u8, len: usize, run: F) -> u64
where
    I: DeserializeOwned,
    O: Serialize,
    F: FnOnce(I) -> Result<O, BoundaryError>,
{
    install_panic_hook();
    // SAFETY: 呼び手の約束 (ptr と len は JS が mdag_alloc で取って書き込んだ範囲)
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    let result = serde_json::from_slice::<I>(input)
        .map_err(BoundaryError::invalid_input)
        .and_then(run)
        .and_then(|value| ok_bytes(&value));
    hand_over(match result {
        Ok(bytes) => bytes,
        Err(error) => error_bytes(&error),
    })
}

// 入力の関数を持つ extern "C" の口を作る。本体は call に任せ、関数ごとの違いは入力の型と run だけにする
macro_rules! export_json {
    ($(#[$doc:meta])* $name:ident, $input:ty, $run:expr) => {
        $(#[$doc])*
        ///
        /// # Safety
        /// ptr と len は JS が mdag_alloc で取って書き込んだ範囲であること
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(ptr: *const u8, len: usize) -> u64 {
            // SAFETY: ptr と len は JS が mdag_alloc で取って書き込んだ範囲 (境界のレイヤーの約束)
            unsafe { call::<$input, _, _>(ptr, len, $run) }
        }
    };
}

// ---- 利用者がキーを決める写像の印 ----

// JS の境界のレイヤー (replaceMarks) が包んだ印の外し方は core の marked_map に置く (JS の癖を写す serde の書き方の置き場)。
// 入力で利用者がキーを決める写像 (types、hooks、icons と、候補の問い合わせで戻るタグのキーの icons) はそれを通す

// ---- 入力の形 (設計文書 (b) の表の「入力」の欄) ----
// 欄のない Option と null はどちらも None (TS の `x?: T` と `T | null` の両方を受ける)。余分な欄は読み捨てる

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseDocumentInput {
    source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildModelInput {
    nodes: Vec<OutlineNode>,
    frontmatter: JsValue,
    source: Option<String>,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    types: Option<IndexMap<String, JsValue>>,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    hooks: Option<HookSpec>,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    icons: Option<IndexMap<String, JsValue>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckFrontmatterInput {
    frontmatter: JsValue,
    source: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderDocumentInput {
    source: String,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    types: Option<IndexMap<String, JsValue>>,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    hooks: Option<HookSpec>,
    #[serde(default, deserialize_with = "marked_map::deserialize")]
    icons: Option<IndexMap<String, JsValue>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RenderDocumentOutput {
    parsed: ParsedDocument,
    model: GraphModel,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LayoutDocumentInput {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    #[serde(with = "markdag_core::model::util::pairs")]
    groups_of: IndexMap<u32, Vec<String>>,
    options: Option<LayoutOptions>,
    max_passes: Option<usize>,
    // measured、extraLines、hiddenRoot (どれも省ける)
    #[serde(flatten)]
    routing: RoutingInput,
}

// rects はノードの矩形 (差し替えたあとの場所)。outlines は配置の結果の frames と同じ並びで、省けば rects のまわりに作る
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RouteDocumentInput {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    #[serde(with = "markdag_core::model::util::pairs")]
    groups_of: IndexMap<u32, Vec<String>>,
    #[serde(with = "markdag_core::model::util::pairs")]
    rects: IndexMap<u32, Rect>,
    outlines: Option<Vec<Option<Rect>>>,
    options: Option<LayoutOptions>,
    // measured、extraLines、hiddenRoot (どれも省ける)
    #[serde(flatten)]
    routing: RoutingInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectAndFramesInput {
    input: LayoutInput,
    groups: Vec<GroupDef>,
    #[serde(with = "markdag_core::model::util::pairs")]
    groups_of: IndexMap<u32, Vec<String>>,
    #[serde(with = "markdag_core::model::util::pairs")]
    sibling_order: IndexMap<u32, Vec<u32>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectAndFramesOutput {
    graph: VisibleGraph,
    frames: Vec<Frame>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectInput {
    input: LayoutInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleTaskInput {
    source: String,
    // 原文の型 (number) のまま受ける。整数でない・範囲外・有限でない数の判定は toggle_task に任せる
    #[serde(with = "markdag_core::model::util::js_f64")]
    line: f64,
    cycle: Option<Vec<TaskMark>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NextTaskMarkInput {
    mark: TaskMark,
    cycle: Vec<TaskMark>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NextTaskMarkOutput {
    mark: Option<TaskMark>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceLeadingMarkInput {
    html: String,
    state: TaskState,
    icons: Option<TaskIcons>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceLeadingMarkOutput {
    html: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuggestTagKeysInput {
    tag_keys: Vec<TagKeyDef>,
    prefix: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuggestTagValuesInput {
    tag_keys: Vec<TagKeyDef>,
    key: String,
    prefix: Option<String>,
}

// op は kind で見分ける書き換えの操作。node の id は数のまま受ける (整数でない数と有限でない数は、どのノードの id でもない)
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EditSourceInput {
    source: String,
    op: EditOp,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InspectNodeInput {
    source: String,
    node: NodeTarget,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiffDocumentsInput {
    base: DiffInput,
    next: DiffInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisibleDiffInput {
    diff: CountedDiff,
    visibility: DiffVisibility,
}

// runtime は既定のランタイムのコード (core の IIFE)、css はその既定のスタイルシート (包みの defaults)。
// data は素材 (StandaloneData の欄を持つオブジェクト。利用者の値なので JsValue で受け、$object の包みも外れる)。
// options は素材を除いたページの指定 (title、lang、containerClass、css、head、runtime の差し替え)
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StandalonePageInput {
    runtime: String,
    css: String,
    data: JsValue,
    options: Option<StandaloneOptions>,
}

// ---- 出す関数 (設計文書 (b) の表の順) ----

export_json!(
    /// 原文を解析してノードの木にする (包みの parseDocument)
    mdag_parse_document,
    ParseDocumentInput,
    |input: ParseDocumentInput| Ok(parse_document(&input.source))
);

export_json!(
    /// ノードの木と frontmatter からグラフのモデルを組み立てる (包みの buildModel)。GraphModel のデータ部分を返す
    mdag_build_model,
    BuildModelInput,
    |input: BuildModelInput| {
        let extra = ModelOptions { types: input.types, hook_refs: input.hooks, icons: input.icons };
        Ok(build_model(&input.nodes, &input.frontmatter, input.source.as_deref(), &extra))
    }
);

export_json!(
    /// frontmatter の形と型だけを検査する (包みの checkFrontmatter)
    mdag_check_frontmatter,
    CheckFrontmatterInput,
    |input: CheckFrontmatterInput| Ok(check_frontmatter(&input.frontmatter, input.source.as_deref()))
);

export_json!(
    /// parse と build_model を 1 回の呼び出しで行う (render と単体 HTML の原文の経路。N+1 を避ける)
    mdag_render_document,
    RenderDocumentInput,
    |input: RenderDocumentInput| {
        let parsed = parse_document(&input.source);
        let extra = ModelOptions { types: input.types, hook_refs: input.hooks, icons: input.icons };
        let model = build_model(&parsed.nodes, &parsed.frontmatter, Some(&input.source), &extra);
        Ok(RenderDocumentOutput { parsed, model })
    }
);

export_json!(
    /// 射影、枠、配置の繰り返しを 1 回で行う (view の配置)。LayoutError は error の封筒 (code は layout-error)
    mdag_layout_document,
    LayoutDocumentInput,
    |input: LayoutDocumentInput| {
        Ok(layout_document_with_routing(
            &input.input,
            &input.groups,
            &input.groups_of,
            input.options,
            input.max_passes,
            &input.routing,
        )?)
    }
);

export_json!(
    /// 並べ終えた矩形をそのまま使い、線の道筋だけを求める (中核の crate の route_document)
    mdag_route_document,
    RouteDocumentInput,
    |input: RouteDocumentInput| {
        Ok(route_document(
            &input.input,
            &input.groups,
            &input.groups_of,
            &input.rects,
            &input.outlines.unwrap_or_default(),
            input.options,
            &input.routing,
        )?)
    }
);

export_json!(
    /// 射影と枠のまとまりだけを返す (view の layoutOverride の経路。配置の繰り返しは呼ばない)
    mdag_project_and_frames,
    ProjectAndFramesInput,
    |input: ProjectAndFramesInput| {
        let graph = project(&input.input)?;
        let frames = compute_frames(&graph, &input.groups, &input.groups_of, &input.sibling_order);
        Ok(ProjectAndFramesOutput { graph, frames })
    }
);

export_json!(
    /// 折りたたみを反映した射影 (テストと審判)
    mdag_project,
    ProjectInput,
    |input: ProjectInput| Ok(project(&input.input)?)
);

export_json!(
    /// タスクの行を順の次に進める。書き換えた 1 行 `{ line, text }` か、変えないなら null
    mdag_toggle_task,
    ToggleTaskInput,
    |input: ToggleTaskInput| Ok(toggle_task(&input.source, input.line, input.cycle.as_deref()))
);

export_json!(
    /// クリックで次に進む記号。順にない記号なら `{ mark: null }`
    mdag_next_task_mark,
    NextTaskMarkInput,
    |input: NextTaskMarkInput| Ok(NextTaskMarkOutput { mark: next_task_mark(input.mark, &input.cycle) })
);

export_json!(
    /// ノードの内容の先頭の状態の記号を差し替える (単体 HTML の scratch の切り替え)
    mdag_replace_leading_mark,
    ReplaceLeadingMarkInput,
    |input: ReplaceLeadingMarkInput| {
        Ok(ReplaceLeadingMarkOutput { html: replace_leading_mark(&input.html, input.state, input.icons.as_ref()) })
    }
);

export_json!(
    /// タグのキーの候補
    mdag_suggest_tag_keys,
    SuggestTagKeysInput,
    |input: SuggestTagKeysInput| Ok(suggest_tag_keys(&input.tag_keys, input.prefix.as_deref()))
);

export_json!(
    /// タグの値の候補
    mdag_suggest_tag_values,
    SuggestTagValuesInput,
    |input: SuggestTagValuesInput| {
        Ok(suggest_tag_values(&input.tag_keys, &input.key, input.prefix.as_deref()))
    }
);

export_json!(
    /// 単体 HTML のページの文字列を組み立てる (包みの buildStandaloneHtml と CLI の html。A-017)。
    /// 組み立てられないとき (parsed も source もない、埋め込めないランタイム) は standalone-error の封筒
    mdag_standalone_page,
    StandalonePageInput,
    |input: StandalonePageInput| {
        let defaults = StandaloneRuntime { script: input.runtime, style: input.css };
        Ok(render_standalone_page(&input.options.unwrap_or_default(), &input.data, &defaults)?)
    }
);

export_json!(
    /// 原文に書き換えの操作を当てる。書き換えた行の差し替えの列 (原文の全体は返さない) か、変えない理由か断る理由。
    /// 操作の失敗は ok の値の status で返す
    mdag_edit_source,
    EditSourceInput,
    |input: EditSourceInput| Ok(edit_source(&input.source, &input.op))
);

export_json!(
    /// ノードの種類、名前の入力の初めの値、詳細の原文と、できる操作。id のノードがないか refText が違えば null
    mdag_inspect_node,
    InspectNodeInput,
    |input: InspectNodeInput| Ok(inspect_node(&input.source, &input.node))
);

export_json!(
    /// 2 つのドキュメントの差分 (包みの diffDocuments)
    mdag_diff_documents,
    DiffDocumentsInput,
    |input: DiffDocumentsInput| Ok(diff_documents(&input.base, &input.next))
);

export_json!(
    /// 差分のうち、今の開閉と見せ方で図に見えている分 (包みの visibleDiff)
    mdag_visible_diff,
    VisibleDiffInput,
    |input: VisibleDiffInput| Ok(visible_diff(&input.diff, &input.visibility))
);

// 速さの計測だけで使う関数。`--features measure` のビルドにだけ入り、配布物には入らない。
// 2 つのドキュメントを読んだ結果をインスタンスに持っておき、比べる計算だけを JSON の受け渡しなしで呼べるようにする
#[cfg(feature = "measure")]
mod measure {
    use std::cell::RefCell;

    use markdag_core::diff::Prepared;

    use super::*;

    struct Held {
        next: &'static DiffInput,
        prepared: Prepared<'static>,
    }

    thread_local! {
        static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
    }

    // 2 つのドキュメントを読んで持つ。入力は返さない (計測のインスタンスは使い捨て)
    export_json!(
        mdag_measure_prepare,
        DiffDocumentsInput,
        |input: DiffDocumentsInput| {
            let base: &'static DiffInput = Box::leak(Box::new(input.base));
            let next: &'static DiffInput = Box::leak(Box::new(input.next));
            let prepared = Prepared::of(base, next);
            HELD.with_borrow_mut(|held| *held = Some(Held { next, prepared }));
            Ok(true)
        }
    );

    fn with_held(run: impl FnOnce(&Held) -> usize) -> u32 {
        HELD.with_borrow(|held| held.as_ref().map_or(0, run)) as u32
    }

    /// 持っている 2 つを比べ、変化のあったノードの数だけを返す
    #[unsafe(no_mangle)]
    pub extern "C" fn mdag_measure_compare() -> u32 {
        with_held(|held| {
            let diff = held.prepared.compare();
            diff.nodes.len() + diff.removed.len()
        })
    }

    /// 後のドキュメントの解析とモデルの組み立てを 1 回だけ行い、ノードの数を返す (比べる計算の時間と並べる目安)
    #[unsafe(no_mangle)]
    pub extern "C" fn mdag_measure_read() -> u32 {
        with_held(|held| {
            let parsed = parse_document(&held.next.source);
            let extra = ModelOptions {
                types: held.next.types.clone(),
                hook_refs: None,
                icons: held.next.icons.clone(),
            };
            let model = build_model(
                &parsed.nodes,
                &parsed.frontmatter,
                Some(&held.next.source),
                &extra,
            );
            parsed.nodes.len() + model.relations.len()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use markdag_core::types::HookSpecEntry;

    fn render_input(json: &str) -> RenderDocumentInput {
        serde_json::from_str(json).expect("契約の形の入力")
    }

    #[test]
    fn types_と_hooks_は_object_の包みを外して読む() {
        let input = render_input(
            r#"{"source":"","types":{"$object":[["$number",{"a":1}]]},"hooks":{"$object":[["$object",{"kind":"invalid"}]]}}"#,
        );
        let types = input.types.expect("types がある");
        assert_eq!(types.keys().collect::<Vec<_>>(), ["$number"]);
        assert_eq!(
            types["$number"],
            JsValue::Object(IndexMap::from([("a".to_string(), JsValue::Number(1.0))]))
        );
        let hooks = input.hooks.expect("hooks がある");
        assert_eq!(hooks.keys().collect::<Vec<_>>(), ["$object"]);
        assert_eq!(hooks["$object"], HookSpecEntry::Invalid);
    }

    #[test]
    fn 包みでない写像はそのまま読む() {
        // 欄が 2 つなら JS は包まない。$object の値が組の配列でなければ包みとみなさない (JsValue と同じ)
        let input = render_input(r#"{"source":"","types":{"$number":1,"b":2},"hooks":null}"#);
        assert_eq!(
            input
                .types
                .expect("types がある")
                .keys()
                .collect::<Vec<_>>(),
            ["$number", "b"]
        );
        assert!(input.hooks.is_none());
        let input = render_input(r#"{"source":"","types":{"$object":[1]}}"#);
        assert_eq!(
            input
                .types
                .expect("types がある")
                .keys()
                .collect::<Vec<_>>(),
            ["$object"]
        );
        assert!(input.hooks.is_none());
    }

    #[test]
    fn 包みの中の同じキーは最初の位置に最後の値() {
        let input = render_input(r#"{"source":"","types":{"$object":[["a",1],["b",2],["a",3]]}}"#);
        let types = input.types.expect("types がある");
        assert_eq!(types.keys().collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(types["a"], JsValue::Number(3.0));
    }

    #[test]
    fn 包みの中の値が型に合わなければ読めない() {
        let result = serde_json::from_str::<RenderDocumentInput>(
            r#"{"source":"","hooks":{"$object":[["$number",{"kind":"x"}]]}}"#,
        );
        assert!(result.is_err());
    }

    #[test]
    fn 誤りの封筒は文面を_json_の文字列として書く() {
        let bytes = error_bytes(&BoundaryError {
            code: "invalid-input",
            message: "\"引用\" と \\".to_string(),
        });
        let value: serde_json::Value = serde_json::from_slice(&bytes).expect("JSON");
        assert_eq!(
            value,
            serde_json::json!({ "error": { "code": "invalid-input", "message": "\"引用\" と \\" } })
        );
    }
}
