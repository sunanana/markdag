// 外部と通信しない入口。既定の入口と同じものを公開する。違いは、render が飾りのライブラリを CDN から読まないこと
// (数式とコードの飾りは、ページにある KaTeX と highlight.js だけを使う) と、init が既定で読む markdag.wasm の場所。
// 編集の層が使う内側の口 (図の中の検索とつなぐ口と、図に描くタグの値の字) だけは、編集の層がこの入口しか読めないので、ここから多く出す (公開する型には出さない)。
import { initFromEntry, type WasmSource } from './wasm/boundary';

export { createHookBridge } from './bridge';
export type { HookBridge, HookBridgeOptions } from './bridge';
export { HOOK_EVENTS } from './model/hooks';
export type { BeforeHookEvent, HookApi, HookContext, HookContexts, HookDecoration, HookDocument, HookEdge, HookEvent, HookGroup, HookLayoutInfo, HookModule, HookNode, HookTransform, HookTraversal, OnHookEvent, ResolvedHook, ResolvedHooks, ValueHookEvent } from './model/hooks';
export { diffDocuments, visibleDiff } from './diff/diff';
export type { ChangeKind, ChangeRef, CodeLine, ContentDiff, ContentPart, DiffInput, DiffVisibility, DocumentDiff, KeyedChanges, LineDiff, LinkTarget, NodeDiff, NodeKind, NodeRef, NodeSide, Op, Place, RelationChange, RelationRef, RemovedNode, SetChange, TagLinkChange, ValueChange, VisibleDiff } from './diff/diff';
export { editSource, inspectNode } from './edit/edit';
export type { EdgeTarget, EditLine, EditNote, EditNoteCode, EditOp, EditOutcome, EditReason, EditReasonCode, EditRename, EditSelection, InspectNodeResult, NodeTarget, TagRef } from './edit/edit';
export { buildModel, checkFrontmatter } from './model/model';
export type { Diagnostic, DimDisplayMode, Direction, DisplayMode, EditorModeSetting, EditorSettings, GraphModel, GroupDef, IconColor, IconDef, IconKind, IconTable, LegendItem, LegendPosition, ModelOptions, SegmentPosition, SourcePosition, TagDisplayMode, TaskDimOptions } from './model/model';
export { formatTag, PRIMITIVES, suggestTagKeys, suggestTagValues } from './model/tags';
/** @internal */
export { tagValueText } from './model/tags';
export type { Primitive, TagKeyDef, TagValueType } from './model/tags';
export { DEFAULT_TASK_CYCLE, isTaskMark, nextTaskMark, parseDocument, replaceLeadingMark, TASK_MARKS, TASK_STATES, taskMarkOf, taskStateOf, toggleTask } from './parse/document';
export type { NodeTag, OutlineNode, ParsedDocument, TagLink, TaskIcons, TaskMark, TaskState } from './parse/document';
export { formatDiagnostics, render } from './render';
export type { MarkdagDiagram, RenderOptions, UpdateOptions } from './render';
/** @internal */
export type { DiagramUpdater } from './render';
export type { RelationKind } from './layout/input-types';
export type { PlacedEdge, Rect } from './layout/layout';
export type { VisibleEdge } from './layout/project';
export { attachSearch } from './search/attach';
export type { DiagramSearch } from './search/attach';
/** @internal */
export { connectSearchHost } from './search/host';
/** @internal */
export type { ClosedMatch, SearchHost, SearchKeep, SearchLink } from './search/host';
export { mountStandalone } from './standalone/mount';
export type { StandaloneData, StandaloneDiagram, StandaloneState, StandaloneTasks, StandaloneViewOptions } from './standalone/mount';
export { prepareViewDiff } from './view/diff/prepare';
export type { ViewDiff } from './view/diff/prepare';
export type { IconResolver } from './view/icon-resolver';
export { MarkdagView } from './view/view';
export type { BranchColor, CanvasTarget, DragToPan, FitInset, LayoutSnapshot, NodeRectsOptions, OverlayAnchor, OverlayPlacement, OverlaySpan, OverlayTarget, ViewDocument, ViewHooks, ViewInteraction, ViewListeners, ViewOptions, ViewTransform } from './view/view';
/** @internal */
export type { LayoutOverride } from './view/view';
export { isReady, MarkdagError, WasmNotReadyError, WasmTrapError } from './wasm/boundary';
export type { WasmSource } from './wasm/boundary';

// wasm の読み込み。解析、モデルの組み立て、配置は Rust (wasm) を呼ぶので、使う前に 1 度だけ await init() を待つ。
// 待つ前に呼ぶと WasmNotReadyError を投げる (createHookBridge と、wasm を呼ばない写しの関数 (formatTag、formatDiagnostics、taskMarkOf など) は待たずに使える)。
// source を省くと、この入口のファイルと同じ場所の markdag.wasm を読む (Node では file: の URL をファイルとして読む)。
// IIFE の配布物 (script タグ 1 本の版) は wasm を焼き込んであるので、source なしでそれを読む
export function init(source?: WasmSource): Promise<void> {
    // new URL の引数はこのリテラルの形のまま書く。利用者のバンドラ (Vite、webpack 5) はこの形を見つけたときだけ markdag.wasm を成果物に写す。
    // @vite-ignore はこのパッケージのビルドが書き換えないための印で、配布物ではビルドの台本が外す (A-198)
    return initFromEntry(source, () => new URL(/* @vite-ignore */ './markdag.wasm', import.meta.url));
}
