// 図の描画と操作。渡された要素の中に、HTML の絶対配置 (ノード) と SVG (線、枠、開閉の円) で図を組み立てる。
// ノードの実測のサイズを射影と配置に渡し、結果を補間しながら反映する。折りたたみ、ズームとパン、全体表示、
// 詳細の吹き出し、線とグループの強調、凡例を受け持つ。外の層 (GUI 編集) には、選択の印、ノードの位置、図の上に要素を重ねて
// 相手に付いていかせる重ね置きの層を出す (選択の状態と重ねる要素の中身は外が持つ)。見た目は同梱のスタイルシートが持つ。
// グループの枠は、1 つの矩形のまとまりにできれば箱として置き、枠どうしとメンバーでないノードが重ならないようにする (配置は Rust)。
// まとまりにできない枠だけ、メンバーでないノードが枠の矩形に入り込まないよう、間隔を空けて配置をやり直す (枠の分割は行わない)。
import { visibleDiff, type DocumentDiff, type VisibleDiff } from '../diff/diff';
import type { LayoutInput } from '../layout/input-types';
import { boundsOf, layoutDocument, LAYOUT_DEFAULTS, routeDocument, type DocumentLayout, type ExtraLine, type FrameEntry, type FrameRoom, type MeasuredTitle, type PlacedAggregate, type PlacedEdge, type Rect, type Routing } from '../layout/layout';
import { project, type VisibleGraph } from '../layout/project';
import type { OutlineNode, ParsedDocument } from '../parse/document';
import { DEFAULT_TASK_CYCLE, taskMarkOf, type TaskMark } from '../parse/task';
import { elementAt, focusedIn, isFocusNowhere } from './focus';
import { Host, setHost } from './host';
import { frameOutline, framePadding, LABEL_HEIGHT, projectAndFrames, type Frame } from './frames';
import type { HookDecoration } from '../model/hooks';
import { runAll } from '../run-all';
import { type Direction, type DisplayMode, type GraphModel, type GroupDef, type TagDisplayMode } from '../model/model';
import { clientSpaceOf, isSameScale, parentScaleOf, spaceFrom, type ClientSpace, type ParentScale } from './client-space';
import { hasDrawnContent } from './diff/content';
import { GhostLayer } from './diff/ghost-layer';
import { layoutWithGhosts, planGhosts, shownGhosts } from './diff/ghosts';
import { LineBlur } from './diff/line-blur';
import { DiffLines, movePath, type EdgeMark } from './diff/lines';
import { NodeMarks } from './diff/marks';
import { MoveCopies } from './diff/motion';
import { setDiffPort, type DiffPort } from './diff/port';
import { differingNodes, drawnPartOf, hasDrawnChange, type ViewDiff } from './diff/prepare';
import { PulseLayer } from './diff/pulses';
import { RASTER, RasterScale } from './diff/raster';
import { finishFades, isDiffMotion, RepeatingMotion } from './diff/repeating';
import { DiffState } from './diff/state';
import { arrowOf, badgeAt, besideFold, lightestOf, placeBadge, weightAt, type BadgeAround, type BadgePlace, type FoldSide, type Size } from './edges/badges';
import { draftOf, type DraftEnd, type LinkDraft } from './edges/draft';
import { boxesOf, drawRoutes, roomOf, type DrawnRoute, type DrawnRoutes } from './edges/drawn';
import { drawingOrder, type DrawnItem } from './edges/order';
import { casingDashes, linePaints, plainDashes, repaints, shownPoints, type LineLook, type LinePaint, type PaintedPart } from './edges/owners';
import { distanceTo as distanceToLine, nearestLine } from './edges/pick';
import { drawnRoutesOf, NO_ROUTES, type AnchorOn, type LabelShift, type Routes } from './edges/routes';
import { cleaned, type Drawn, type Range } from './edges/polyline';
import { aloneOf } from './edges/shares';
import { axesOf, shiftsBetween, stretchedRoutes, withBends, withHubShifts } from './edges/stretch';
import { Trunks, type TrunkLook, type TrunkOwner } from './edges/trunks';
import { unwrapEmoji, wrapEmoji } from './emoji';
import { groupBands, groupLabels } from './group-parts';
import { redrawIconMark } from './icon-mark';
import { frameLabelParts, groupIconRefs, groupLogoHtml, IconSvgStore, legendLogoHtml, nodeIconRefs, withIconMarks, type IconRenderContext } from './icons';
import { isPaintOnly, LabelWidths, measureTitles, rowHeightOf } from './measured';
import { movedFrom, PanZoom } from './pan-zoom';
import { lightEdge, PushBack, pushParts, type Push, type PushToward, type Reaction } from './push-back';
import { arrowMarker, placeAfter, svgElement, writeAttribute } from './svg';
import { setSearchPort, type GroupMark, type SearchListener, type SearchMarks, type SearchPort, type ShownPlaces, type Travel } from './search-port';
import { addGoneLine, arrangeContent, contentParts, fillTagLine, isOnGoneLine, matchParts, namePlaceOf, redrawTagLogos, tagLineOf, TASK_LABEL_CLASS, wholeContentOf, type Measurable, type TagLineContent } from './tag-line';

// 標準の配置 (レイアウト木 + flextree) の代わりに使う配置。別の方式と見比べるための差し込み口で、
// 兄弟の並びは結果の縦の位置から決め、動きの補間はしない
/** @internal */
export type LayoutOverride = (graph: VisibleGraph) => { rects: Map<number, Rect>; edges: PlacedEdge[] };

// 付け替えのドラッグを今離すと消える線の見た目 (差分の消えた線と同じ赤い点線。点滅は CSS が data-blink を見て付ける)
const REMOVED_LINE = { stroke: 'var(--markdag-diff-removed)', strokeDasharray: '0.1 5', strokeLinecap: 'round', strokeWidth: '2' } as const;

// ノードごとの実効の詳細の見せ方。文書の指定に、薄く表示するノードで「出さない」(never) が加わる
type NodeDetailsMode = DisplayMode | 'never';
type PopoverPart = 'details' | 'tags';

// 見る人の操作の解釈。view は閲覧 (今までどおり)。edit は操作の解釈を外 (GUI 編集の層) に任せる形で、
// 文書の強調の指定によらず線と枠を押せるようにし、クリックと Esc では線とグループの強調を変えず (変えるのはメソッドだけ)、
// タスクは先頭の状態の絵のクリックでだけ切り替え、ノードの箱の上の主ボタンの押下をパンにしない
export type ViewInteraction = 'view' | 'edit';
// 何もないところのドラッグでパンするボタン。primary は主ボタン、middle は中ボタンだけ、both は両方。ホイールと指のドラッグはどれでも効く
export type DragToPan = 'primary' | 'middle' | 'both';
// onCanvasPointerDown の押した相手。frame は枠と枠のラベル、edge は線を押す帯。
// 集約の 1 本か集約点の丸を押したときだけ、aggregate に集約のキーが入る (edge はまとめた線の最初の線)
export type CanvasTarget = { kind: 'blank' } | { kind: 'frame'; id: string } | { kind: 'edge'; edge: PlacedEdge; aggregate?: string };
// addHooks で足せる受け口。decorateNode は足せない (ノードの飾りはアプリとフックのもの)
export type ViewListeners = Omit<ViewHooks, 'decorateNode'>;
// 最後に setDocument で渡された文書 (解析の結果と、それから組み立てたモデル)
export interface ViewDocument {
    parsed: ParsedDocument;
    model: GraphModel;
}
// 枝の起点ごとの線の色。label は起点のノードの名前 (refText、なければ #id)。図の凡例の線の色の段と同じ値
export interface BranchColor {
    id: number;
    label: string;
    color: string;
}
// attachOverlay の相手。node はノードの箱、nodes は見えているノードの箱を全部囲む矩形、
// group はグループの枠 (描いていなければ見えているメンバーの箱を全部囲む矩形)。枠が 2 つ以上あれば frame 番目 (描いた順。
// onFrameClick の frame と同じ数え方) の枠で、省いたときとその番号の枠がないときは最初の枠
export type OverlayTarget = { node: number } | { nodes: number[] } | { group: string; frame?: number };
// top / bottom / left / right: 相手の矩形の外の辺の中央に、gap だけ離して置く。top-right: 右上の角に要素の中心を置く。
// label: ノードの文字か枠のラベルの矩形にそろえ、図の倍率を掛ける (要素の幅と高さは図の座標で入れ、transform で拡大する)。
// nodes では cover、枠を描いていない group では top として扱う。cover: 相手の矩形を覆う (倍率は掛けない)
export type OverlayPlacement = 'top' | 'bottom' | 'left' | 'right' | 'top-right' | 'label' | 'cover';
// place を配列で渡すと、図の領域に収まる最初のものを使う (どれも収まらなければ最初のもの)。gap は図の要素の中の px で、省くと 8。
// within は、top と bottom の置き場を左右に収める範囲を返す (置くたびに呼ぶ)。渡すと、top と bottom を範囲に収まるよう左右にずらし、
// 図の領域に上下が収まるかで選ぶ。範囲より広い要素は右の辺を範囲の右にそろえる。null を返すとずらさない
export interface OverlayAnchor {
    target: OverlayTarget;
    place: OverlayPlacement | OverlayPlacement[];
    gap?: number;
    within?: () => OverlaySpan | null;
    // top と bottom の置き場が重ならないようにする、図の領域の左上からの、図の要素の中の px の矩形を返す (置くたびに呼ぶ)。重なる置き場は矩形の左へずらし、
    // 左に入らなければ次の置き場にする。どの置き場でも重なるなら、図の領域に収まる最後の置き場に、重なったまま置く
    /** @internal */
    avoid?: () => Rect | null;
}
// 重ねた要素を左右に収める範囲。図の領域の左上からの、図の要素の中の px
export interface OverlaySpan {
    left: number;
    right: number;
}
// 全体表示で避ける、図の領域の辺からの幅 (図の要素の中の px)。省いた辺は 0
export interface FitInset {
    left?: number;
    top?: number;
    right?: number;
    bottom?: number;
}
// nodeRects の読み方。settled なら、動きの途中でも動き終えたあとの位置 (配置の目標) を今の表示の変換で返す
export interface NodeRectsOptions {
    settled?: boolean;
}

export interface ViewOptions {
    /** @internal */
    showIds: boolean;
    animate: boolean;
    // 詳細の見せ方。auto は文書の指定 (なければ hover) に従う。それ以外は、見る人の選択を文書の指定より優先する
    details: 'auto' | DisplayMode;
    // 凡例を図の右上に出すか。出す項目は文書の指定に従う
    legend: boolean;
    // 背景の明暗。線の縁取りや吹き出しの色が、これに合わせて変わる
    theme: 'light' | 'dark';
    /** @internal */
    layoutOverride: LayoutOverride | null;
    // 見る人の操作の解釈。切り替えると、線を押す帯と枠の押せる印を作り直す
    interaction: ViewInteraction;
    // 何もないところのドラッグでパンするボタン。これだけを変えるときは配置をやり直さない
    dragToPan: DragToPan;
}

// 配置をやり直すたびに外へ渡す、その時点の結果。指標の計算など、図の外での確認に使う
export interface LayoutSnapshot {
    totalNodes: number;
    visibleNodes: number;
    layoutMs: number;
    excludedEdges: number;
    rects: Map<number, Rect>;
    edges: PlacedEdge[];
    gaps: Map<number, number>;
    graph: VisibleGraph;
}

// 図の表示位置。図の座標の点 (px, py) は、図の領域の左上から (x + px * k, y + py * k) の位置に描かれる
export interface ViewTransform {
    x: number;
    y: number;
    k: number;
}

export interface ViewHooks {
    // タスクのノードがクリックされた。状態は原文が持つので、切り替えは呼び出し側が原文を書き換えて行う。
    // cycle は、文書が決めたクリックで進む記号の順 (toggleTask にそのまま渡せる)。
    // addHooks で足した受け口は、render の toggleTasks (GUI 編集の Space) でまとめて進めたときも、タスクごとに呼ばれる
    onToggleTask?: (node: OutlineNode, cycle: readonly TaskMark[]) => void;
    // ノードの文字がクリックされた。asTaskToggle は、そのクリックをタスクの切り替えとして扱ったか。
    // リンクや、自分の操作を持つ入れ子の部分のクリックでは呼ばない
    onNodeClick?: (node: OutlineNode, asTaskToggle: boolean) => void;
    // 開閉の円がクリックされた。folded は切り替えたあとの状態。false を返すと、その開閉を行わない。
    // メソッド (setFolded, expandAll, revealNode ほか) による変更は、この受け口を通らない
    beforeFold?: (node: OutlineNode, folded: boolean) => boolean;
    // 線を選ぶ、または選択を解く直前。解くときの edge は null。false を返すと、選択をそのままにする
    beforeSelectEdge?: (edge: PlacedEdge | null, byUser: boolean) => boolean;
    onSelectEdge?: (edge: PlacedEdge | null, byUser: boolean) => void;
    // グループを選ぶ、または選択を解く直前。解くときの id は null
    beforeSelectGroup?: (id: string | null, byUser: boolean) => boolean;
    onSelectGroup?: (id: string | null, byUser: boolean) => void;
    // 詳細の吹き出しを出す直前。pinned は、印のクリックで出したままにするか。false を返すと出さない
    beforeDetailsShow?: (node: OutlineNode, pinned: boolean, byUser: boolean) => boolean;
    onDetailsShow?: (node: OutlineNode, pinned: boolean, byUser: boolean) => void;
    onDetailsHide?: (node: OutlineNode, pinned: boolean) => void;
    // ノードに足す飾り (クラス、説明、短い文字) を返す。要素を作り直したときと refreshDecorations で呼ぶ
    decorateNode?: (node: OutlineNode) => HookDecoration | null;
    onLayout?: (snapshot: LayoutSnapshot) => void;
    // 枝の開閉が変わった。folded は閉じているノードの id (昇順)。byUser は、見る人の操作 (開閉の円のクリック) によるものか。
    // メソッドの呼び出しによる変更でも呼ぶ (byUser は false)。文書の差し替えで開閉が初期の状態に戻るときは呼ばない
    onFoldChange?: (folded: number[], byUser: boolean) => void;
    // 表示位置が変わった。byUser は、見る人の操作 (ドラッグ、ホイール、ピンチ) によるものか
    onTransform?: (transform: ViewTransform, byUser: boolean) => void;
    // ここから下の押下とクリックの受け口は、interaction によらず呼ぶ。
    // ノードの箱の押下。どのボタンでも、箱の中の伝搬止めより先に呼ぶ。中で preventDefault すると文字の選択などの既定の動きを止められる
    onNodePointerDown?: (node: OutlineNode, event: PointerEvent) => void;
    // ノードの文字 (label)、ノードの中に開いた詳細 (details)、吹き出しの詳細 (popover) のダブルクリック。タグの上では呼ばない。図はズームしない
    onNodeDoubleClick?: (node: OutlineNode, place: 'label' | 'details' | 'popover', event: MouseEvent) => void;
    // タグの要素 (interaction が edit のときだけタグごとに分かれる) のクリック。place はノードの中 (node) か吹き出しの中 (popover)。
    // 押してから 4px 以上動いたら呼ばない。ダブルクリックでは 2 回呼ぶ
    onTagClick?: (node: OutlineNode, key: string, place: 'node' | 'popover', event: MouseEvent) => void;
    // 線を押す帯のクリック。押してから 4px 以上動いたら呼ばない
    onEdgeClick?: (edge: PlacedEdge, event: MouseEvent) => void;
    // 枠と枠のラベルのクリック (4px の判定は線と同じ)。押せる枠 (文書が groupHighlight を切っていないか、interaction が edit) だけ。
    // frame は押した枠が、描いた順でそのグループの何番目の枠か (0 から。枠とそのラベルは同じ番号)
    onFrameClick?: (id: string, event: MouseEvent, frame: number) => void;
    onFrameDoubleClick?: (id: string, event: MouseEvent, frame: number) => void;
    // ノードと開閉の円でない所の押下。パンになる押下でも呼ぶ。押せない枠の内側は何もないところ (blank) になる
    onCanvasPointerDown?: (event: PointerEvent, target: CanvasTarget) => void;
    // 何もないところのクリック。押してから 4px 以上動いたら呼ばない
    onCanvasClick?: (event: MouseEvent) => void;
    // setIconSvg でロゴの SVG の置き場の中身が変わった。図の描き直しのあとに呼ぶ (groupLogo を呼び直すと新しいロゴが入る)
    onIconSvg?: (ref: string) => void;
    // 図が片付く途中、図の要素がまだあるうちに 1 回呼ぶ (destroy、同じ要素への描き直し、描く途中の例外のどれでも)。
    // 図のまわりの部品が、自分の片付けをするために使う。このあとは、どの受け口も呼ばない
    /** @internal */
    onDestroy?: () => void;
}

// addHooks で足した受け口との重ね方。どちらも、コンストラクタの受け口、足した順の受け口の順に呼ぶ。
// before は、どれかが false を返したらそこで止めて取りやめる (残りは呼ばない)。on は全部呼ぶ。
// onDestroy だけは順が違うので (足した受け口が先)、ここに入れず destroy が直接呼ぶ
const LISTENER_KINDS = {
    onToggleTask: 'on',
    onNodeClick: 'on',
    beforeFold: 'before',
    beforeSelectEdge: 'before',
    onSelectEdge: 'on',
    beforeSelectGroup: 'before',
    onSelectGroup: 'on',
    beforeDetailsShow: 'before',
    onDetailsShow: 'on',
    onDetailsHide: 'on',
    onLayout: 'on',
    onFoldChange: 'on',
    onTransform: 'on',
    onNodePointerDown: 'on',
    onNodeDoubleClick: 'on',
    onTagClick: 'on',
    onEdgeClick: 'on',
    onFrameClick: 'on',
    onFrameDoubleClick: 'on',
    onCanvasPointerDown: 'on',
    onCanvasClick: 'on',
    onIconSvg: 'on',
} as const satisfies Record<Exclude<keyof ViewListeners, 'onDestroy'>, 'before' | 'on'>;
type ListenerName = keyof typeof LISTENER_KINDS;
// 線とグループの選択の入れ物。選ぶたび、外すたびに新しいものに替え、中身は書き換えない (開閉の Set も同じ)。
// 操作は、知らせる直前に、自分の置いた入れ物がそのまま残っているかを見る。替わっていれば、途中の受け口の中で済んだ別の操作が
// 自分で知らせているので、知らせない (中身の比べでは、変えて元に戻したことが分からない)
interface EdgeChoice {
    readonly key: string | null;
}
// ids の先頭が代表 (selectGroup の選択)、残りは selectGroups で一緒に強調しているグループ (選んだ順)。空なら選んでいない
interface GroupChoice {
    readonly ids: readonly string[];
}
// 図の側の都合で外した選択の入れ物 (外していなければ null)。まだ外へ知らせていない
interface DroppedChoice {
    edge: EdgeChoice | null;
    group: GroupChoice | null;
}

// 1 回の差し替えの進み具合。描く途中でアプリのコードが同じドキュメントを渡し直したら、そちらが続きを引き継ぐ
interface Replacement {
    // closing は前の吹き出しを閉じている、emptied は前のノードを外している、received は新しいドキュメントを受け取った
    stage: 'closing' | 'emptied' | 'received';
    // 差し替えの前に開いていた吹き出し。木の形が同じなら、描いたあとに出し直す
    popover: { id: number; pinned: boolean } | null;
    isSameShape: boolean;
    keepsFold: boolean;
}

// 図に出る変化がある差分を出している間だけの層と動き。どれも一緒に入れて、一緒に外す
interface DrawnDiff {
    lines: DiffLines;
    // 移動のコピーの層。動いたノードがなければ null
    copies: MoveCopies | null;
    pulses: PulseLayer;
    lineBlur: LineBlur;
    raster: RasterScale;
    motion: RepeatingMotion;
    // 前のドキュメントでノードの入っていたグループ。ここにないグループの枠は、新しくできたもの
    baseGroups: ReadonlySet<string>;
}
type Listener = (...args: unknown[]) => unknown;
// 片付いた図の受け口 (何も呼ばない)
const NO_HOOKS: ViewHooks = {};

// 図ごとの、addHooks で足した受け口 (足した順) を読む口。図のメソッドにすると公開の型に出るので、モジュールの中の入れ物で持つ
const addedListeners = new WeakMap<MarkdagView, () => readonly ViewListeners[]>();

// 足した受け口の onToggleTask だけを、足した順に呼ぶ (入口からは出さない)。図の外でいくつかのタスクをまとめて進めたとき (render の
// toggleTasks) に、印のクリックと同じく足した受け口へ知らせる。コンストラクタの受け口 (原文を書き換える側) は呼ばない (呼ぶと 2 段進む)
export function callAddedToggleTask(view: MarkdagView, node: OutlineNode, cycle: readonly TaskMark[]): void {
    for (const listeners of addedListeners.get(view)?.() ?? []) if (!view.destroyed) listeners.onToggleTask?.(node, cycle);
}

const { paddingX } = LAYOUT_DEFAULTS;

// 最初に開いておく深さ (frontmatter の markdag.initialExpandLevel)。整数でなければ -1 (すべて開く)。
// 型の違う値の警告はスキーマ (model 層) が出すので、ここでは黙って -1 にする
function initialExpandLevelOf(frontmatter: Record<string, unknown>): number {
    const options: unknown = typeof frontmatter === 'object' && frontmatter !== null ? frontmatter.markdag : undefined;
    const level: unknown = typeof options === 'object' && options !== null ? (options as Record<string, unknown>).initialExpandLevel : undefined;
    return typeof level === 'number' && Number.isInteger(level) ? level : -1;
}

// 枝の色の一覧。枝の起点 (指定がなければノード) に、この順で割り当て、尽きたら頭に戻る
const BRANCH_COLORS = ['#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'];
// 枝の指定がある文書で、どの枝にも入らないノードの色。線の色は出発ノードの色なので、その線もこの色になる
const NO_BRANCH_COLOR = 'var(--markdag-edge-tree)';
// 強調した線の太さ。線と、その両端のノードの下線と開閉の円をこの太さでそろえて、1 本につながって見えるようにする
const HIGHLIGHT_WIDTH = 3;
// relations の線の太さ。CSS の .mdag-edge の stroke-width と同じ値
const RELATION_WIDTH = 1.6;
const DURATION = 350;
// 差分の印が薄れる長さを CSS に渡す変数
const FADE_TIME = '--mdag-diff-time';
// 呼ぶ側が時間を決めないときに、差分が薄れる時間 (ミリ秒) と、薄れさせるノードの数の上限 (超えると、薄れる途中で画面が秒の単位で止まる)
const FADE_MS = 1500;
const MOST_FADING = 500;
// 検索の一致へ、枝の開閉なしで移るときの動き
const SLIDE_DURATION = 250;
// 画像が続けて届く間、配置のやり直しを待つ時間。最後に届いてから IMAGE_QUIET たつか、待ち始めから IMAGE_LIMIT たったら配置する
const IMAGE_QUIET = 150;
const IMAGE_LIMIT = 500;
// 検索の間の線と下線の濃さ (薄くしたノードと同じ濃さ)
const SEARCH_SHADE = '0.35';
// 開閉の丸の外の端と、箱の外に重ねる検索の札の間 (図の要素の中の px)
const SEARCH_LABEL_GAP = 4;
// 箱の上の辺から、題の 1 行目の真ん中まで。測っていないノードの値で、配置の側も同じ値を既定にしている
const TITLE_MIDDLE = 10;
// 枠のラベルの左端の、枠の左の辺からの距離
const FRAME_LABEL_INSET = 6;
// 詳細を開いたノードの、題の右端から、題の高さの下線が始まるまでの空き
const TITLE_GAP = 14;
// 矢じりの先と、相手の箱の間。配置の側 (Rust の線の入る点) も同じ値を持つ
const ARROW_GAP = 4;
// 詳細を開いたノードに、ツリーの線と矢印の両方が入るときに、矢印を題の高さから上げる量
const OPEN_ARROW_LIFT = 4;
// 線の真ん中から、押す帯の端まで (CSS の .mdag-edge-hit の太さの半分) と、帯の上にあるかを確かめるときの余裕
const HIT_REACH = 8;
const HIT_SLACK = 0.5;
// 線の太さの半分が図の範囲からはみ出さないように、線の範囲に足す幅
const LINE_ROOM = 2;
// 集約点の丸の半径
const AGGREGATE_POINT_RADIUS = 3;
// 開閉の丸の半径。上から下の範囲では丸の中心を下線から半径の FOLD_HANG 倍だけ下げ、丸の上の端が下線を少しまたぐ形にする。
// 配置の側 (Rust の線の出る点) も同じ値を持つ
const FOLD_RADIUS = 6;
const FOLD_HANG = 0.7;
// 開閉の丸の中心から、太くした線を含む丸の外側まで
const FOLD_EXTENT = FOLD_RADIUS + HIGHLIGHT_WIDTH / 2;
// 入れ子の 1 段ごとに外の枠を広げる幅 (枠の余白の段の差)
const NEST_STEP = framePadding(1).side - framePadding(0).side;
// 集約のキー (集約の 1 本と丸の data-key) の頭
const AGGREGATE_KEY_PREFIX = 'aggregate:';
// focusNode で指定したノードを置く、図の領域の上の位置。左と上にはみ出して描かれる内容も見えるよう、隅から離している
const FOCUS_POINT = { x: 160, y: 120 };
// 見る人のズームと zoomBy の、倍率の下限と上限
const SCALE_LIMITS = { min: 0.05, max: 8 };

const stop = (event: Event): void => event.stopPropagation();
// 図の領域の中で、自分のクリックを持つもの (枠のほか)
const OWN_CLICKS = '.mdag-edge-hit, .mdag-aggregate-point, .mdag-box, .mdag-fold';

// 図の領域の最後の押下。続く click と dblclick が読むので、離したあとも次の押下まで持つ
interface Press {
    x: number;
    y: number;
    pointerId: number;
    // 押した枠 (枠でなければ null)。要素は描き直しで作り直されるので、グループとメンバーで見分ける。
    // 文書が替わったら、メンバーを空にする。同じグループとメンバーの枠があっても、押した枠とみなさない
    frame: { id: string; members: readonly number[] } | null;
    // 離すまでページに残す、押した枠の要素。押した要素がページからなくなると、ブラウザは click を送らない
    held: Element | null;
}

// 重ねた要素と相手の間を省いたときの値 (図の要素の中の px)
const OVERLAY_GAP = 8;
// ensureVisible で、図の領域の辺から残す幅を省いたときの値 (図の要素の中の px)
const VISIBLE_MARGIN = 24;

// attachOverlay で重ねた要素。hiddenByView は view が相手を見失って hidden にしたか (戻すのは自分で隠したものだけ)。
// sized は view が幅と高さを入れたか (label と cover)。saved は、外すときと自分の大きさで置き直すときに戻す、元の style の値
interface OverlayEntry {
    element: HTMLElement;
    anchor: OverlayAnchor;
    hiddenByView: boolean;
    sized: boolean;
    saved: { width: string; height: string; transform: string };
}
// 重ねた要素を置き直す 1 回分の読み取り。画面の矩形の直し方 (図の領域の大きさを含む)、見えているノード、図の倍率
interface OverlayContext {
    space: ClientSpace;
    visible: Set<number>;
    k: number;
}
// 重ねる相手の矩形 (図の領域の左上からの、図の要素の中の px)。label は文字か枠のラベルの矩形で、ないときの label は labelAs の置き方で扱う
interface OverlaySubject {
    rect: Rect;
    label: Rect | null;
    labelAs: 'cover' | 'top';
}

// 図の中に置かれているか (display: none や、閉じた details の中なら false)。まだ届かず大きさが 0 の画像も、置かれていれば true
const isLaidOut = (element: Element): boolean => (typeof element.checkVisibility === 'function' ? element.checkVisibility() : element.getClientRects().length > 0);

// 要素の今の矩形を、図の領域の左上からの、図の要素の中の px で読む
const rectWithin = (element: Measurable, space: ClientSpace): Rect => space.rect(element.getBoundingClientRect());

// 重ねた要素を place に置いたときの矩形。own は要素の大きさ (top、bottom、left、right、top-right で使う)
function overlaySpot(place: OverlayPlacement, subject: OverlaySubject, own: { width: number; height: number }, gap: number): Rect & { place: OverlayPlacement } {
    const { rect } = subject;
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (place === 'top') return { place, x: cx - own.width / 2, y: rect.y - gap - own.height, ...own };
    if (place === 'bottom') return { place, x: cx - own.width / 2, y: rect.y + rect.height + gap, ...own };
    if (place === 'left') return { place, x: rect.x - gap - own.width, y: cy - own.height / 2, ...own };
    if (place === 'right') return { place, x: rect.x + rect.width + gap, y: cy - own.height / 2, ...own };
    if (place === 'top-right') return { place, x: rect.x + rect.width - own.width / 2, y: rect.y - own.height / 2, ...own };
    if (place === 'label' && subject.label) return { place, ...subject.label };
    return { place: 'cover', ...rect };
}

const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => a.size === b.size && [...a].every((item) => b.has(item));
const sameGroupMark = (a: GroupMark, b: GroupMark | undefined): boolean =>
    b !== undefined && a.text === b.text && a.ranges.length === b.ranges.length && a.ranges.every(({ start, end }, index) => start === b.ranges[index]?.start && end === b.ranges[index]?.end);
// 図に出る印と薄さが同じか
function sameMarks(a: SearchMarks | null, b: SearchMarks | null): boolean {
    if (a === null || b === null) return a === b;
    return (
        a.dim === b.dim &&
        a.current === b.current &&
        a.currentGroup?.group === b.currentGroup?.group &&
        a.currentGroup?.member === b.currentGroup?.member &&
        sameSet(a.nodes, b.nodes) &&
        sameSet(a.details, b.details) &&
        a.groups.size === b.groups.size &&
        [...a.groups].every(([id, mark]) => sameGroupMark(mark, b.groups.get(id)))
    );
}

const finiteOrZero = (value: number | undefined): number => (value !== undefined && Number.isFinite(value) ? value : 0);
// 画面の画素の大きさ (devicePixelRatio) として使う値。正の有限の数でなければ 1 とみなす
const pixelRatioOf = (ratio: number): number => (Number.isFinite(ratio) && ratio > 0 ? ratio : 1);

// 表示位置を、外の層 (移動だけ) と図の層 (端数の移動と倍率) の 2 段の transform に分ける。外の層は合成の層で、倍率が変わらない間は
// 描いた絵を描き直さずに動かす。合成の層を端数の位置に置くと文字がぼやけるので、外の層の移動は画面の画素の格子 (1 / ratio の刻み) に
// 丸め、残りの端数を図の層の移動で描く。
// Safari は translate の px を 32 ビットの浮動小数で持つので、1 段の transform では移動を Math.fround した位置に描いていた。
// 2 段を合わせた移動はその値にそろえ、1 段のときと同じ位置に描く (そろえないと、文字の一部の画素が変わる)。倍率はそのまま。
// DOM を使わない計算にして、単体テストから直接呼ぶ (入口からは出さない)
export function layerTransforms({ x, y, k }: ViewTransform, ratio: number, share = 1): { pan: string; canvas: string } {
    const dpr = pixelRatioOf(ratio);
    const [panX, restX] = splitMove(x, dpr);
    const [panY, restY] = splitMove(y, dpr);
    return { pan: `translate(${panX}px, ${panY}px)`, canvas: `translate(${restX}px, ${restY}px) scale(${k / share})` };
}

// 1 つの軸の移動を、外の層の移動と図の層の端数に分ける。ブラウザは 2 段の値をそれぞれ 32 ビットで持ってから合わせるので、
// どちらも 32 ビットで表せる数にして、合わせた値がちょうど Math.fround(移動) になるようにする。外の移動は、いちばん近い刻みの点を
// 32 ビットにした値 (1/1.5 などの刻みの点は割り切れない。ブラウザが持つのはこの値)。端数はその差で、外の移動は 0 か、
// 元の移動と同じ符号で大きさが半分から 2 倍の間にあるので、差も 32 ビットで表せる
function splitMove(move: number, ratio: number): [pan: number, rest: number] {
    const drawn = Math.fround(move);
    const pan = Math.fround(Math.round(drawn * ratio) / ratio);
    return [pan, drawn - pan];
}

// 引いた倍率のズームの間だけ、ノードの箱の中身 (文字、タグ、ロゴ、タスクの印) を行に見える絵に替える (LoD)。倍率が変わるたびに
// 全部の文字を描き直すので、文字の多い図を引いた倍率でズームすると 1 コマが重くなるため。替えるかは、詳細の文字 (.mdag-details の
// 13px) が画面の上で何画素の高さに描かれるかで決める。LOD_ENTER 以下で替え、替えている間は LOD_LEAVE を超えるまで替えたままにする
// (戻す高さを少し上にずらし、切り替えの倍率のあたりで寄せと引きを繰り返したときに、替えたり戻したりが続かないようにする)。
// 目安の値と判定 (usesLod) は、単体テストから直接読む (入口からは出さない)
export const LOD_TEXT_SIZE = 13;
export const LOD_ENTER = 8;
export const LOD_LEAVE = 9;
// ズームの操作のあと、倍率が変わらないままこの時間 (ms) が過ぎたら操作が止まったと見なし、文字に戻す
export const LOD_SETTLE = 200;

// 倍率 k の図で LoD を使うか。ratio は画面の画素の大きさ (devicePixelRatio)、shown は今使っているか
export function usesLod(k: number, ratio: number, shown: boolean): boolean {
    const height = LOD_TEXT_SIZE * k * pixelRatioOf(ratio);
    return height <= (shown ? LOD_LEAVE : LOD_ENTER);
}

// 長さ size の区間 [start, start + size] を [margin, extent - margin] に収める、いちばん短い移動量。収まっていれば 0。
// 収まる幅より長い区間は、始まり (左か上) の辺を margin にそろえる
function shiftInto(start: number, size: number, extent: number, margin: number): number {
    if (start < margin || size > extent - 2 * margin) return margin - start;
    const end = start + size;
    return end > extent - margin ? extent - margin - end : 0;
}

// 幅 width の要素を範囲 span に収める左の辺の位置 (x から、はみ出す分だけずらす)。範囲より広い要素は右の辺を範囲の右にそろえる
function placeInSpan(x: number, width: number, span: OverlaySpan): number {
    if (width > span.right - span.left) return span.right - width;
    return x + shiftInto(x - span.left, width, span.right - span.left, 0);
}

// 置き場が rect に重なれば rect の左へずらす。左の端 (left) までに入らなければ null
function besideRect<T extends Rect>(spot: T, rect: Rect, left: number): T | null {
    const overlaps = spot.x < rect.x + rect.width && rect.x < spot.x + spot.width && spot.y < rect.y + rect.height && rect.y < spot.y + spot.height;
    if (!overlaps) return spot;
    const x = rect.x - OVERLAY_GAP - spot.width;
    return x < left ? null : { ...spot, x };
}

// クリックしても、チェックの切り替えに読み替えてはいけない要素 (それ自身が操作を受けるもの)
const CONTROLS = 'button, input, select, textarea, label, summary, option, video, audio, iframe, [contenteditable], [onclick]';
const INTERACTIVE = `a, ${CONTROLS}`;
// タグの値のリンクの上か。ここの押下とクリックは <a> の既定の動きに任せ、図の操作にも編集の操作にもしない
const isOnTagLink = ({ target }: Event): boolean => target instanceof Element && target.closest(':is(.mdag-tags, .mdag-popover-tags) a') !== null;
const CHECKABLE = 'input[type="checkbox"], input[type="radio"]';

// ノードの文字をクリックしたときに切り替えるチェックボックスを探す。クリックした場所から外側へたどり、
// チェックボックスを 1 つだけ含む最も内側の範囲を採る。2 つ以上ある範囲に達したら、どれのことか決められないのでやめる。
// whole は area を含む内容の全部 (題と続きに分けたノードでは 2 つ) で、area の中で見つからなければ、そこまで広げる
function findLoneCheckbox(area: Element, target: Element, whole: readonly Element[]): HTMLInputElement | null {
    for (let scope: Element | null = target; scope; scope = scope === area ? null : scope.parentElement) {
        const inputs = (scope === area ? whole : [scope]).flatMap((part) => [...part.querySelectorAll<HTMLInputElement>(CHECKABLE)]);
        if (inputs.length === 1) return inputs[0] ?? null;
        if (inputs.length > 1) return null;
    }
    return null;
}

// layer の中身を外す。フォーカスのある要素と iframe は、外れる前に blur や pagehide が動くブラウザがある。まとめて外すと、
// その中でアプリのコードが図を替えたあとの要素まで外れるので、始めにあったものを 1 つずつ外す
function removeChildren(layer: Element): void {
    for (const child of [...layer.childNodes]) {
        try {
            child.remove();
        } catch (error) {
            // 動いたコードが先に外していれば、外すものがないという例外になる
            if (child.parentNode === layer) throw error;
        }
    }
}

function wrapTaskLabel(content: HTMLElement): void {
    let run: ChildNode[] = [];
    const flush = (): void => {
        const first = run[0];
        if (!first) return;
        const label = document.createElement('span');
        label.className = TASK_LABEL_CLASS;
        first.before(label);
        label.append(...run);
        run = [];
    };
    for (const child of [...content.childNodes]) {
        if (child instanceof Element && child.classList.contains('mdag-details')) flush();
        else run.push(child);
    }
    flush();
}

// クリックした場所を囲む、自分の操作を持つ入れ子の部分 (HTML で直接書いたラジオボタンを囲む div など)。
// area そのものと、タスクの文字を包む span は数えない。area の直下の文字 (タスクのラベル) や、詳細の文のクリックでは null になる。
// リンクは文の中に混ざるものなので、リンクがあるだけの段落は、自分の操作を持つ部分とは見なさない
function findNestedZone(area: Element, target: Element): Element | null {
    for (let scope: Element | null = target; scope && scope !== area && !scope.classList.contains(TASK_LABEL_CLASS); scope = scope.parentElement) {
        if (scope.querySelector(CONTROLS)) return scope;
    }
    return null;
}

// タスクの先頭の状態の絵。タスクの文字を包む span の先頭か、その最初の段落の先頭にある。番号付きの項目では絵の前に番号が付くが、
// 番号は要素でない文字なので、絵はどちらでも最初の子の要素になる。差分を出している間に前へ入る、消えた中身と、番号を残すための包みは数えない
const FIRST_ICON = 'svg:nth-child(1 of :not([data-diff-only], span.mdag-diff-kept))';

// クリックした場所が、タスクの先頭の状態の絵の中か
function onTaskIcon(area: Element, target: Element): boolean {
    const label = `:scope > .${TASK_LABEL_CLASS}`;
    const icon = area.querySelector(`${label} > ${FIRST_ICON}, ${label} > p:nth-child(1 of :not([data-diff-only])) > ${FIRST_ICON}`);
    return icon !== null && icon.contains(target);
}

// タスクの状態の絵 (内容の先頭か、最初の段落の開きのタグと番号のあとの SVG) を除いた内容。
// タスクを切り替えると絵だけが変わるので、内容が同じかを比べるときに外す
const withoutLeadingIcon = (html: string): string => html.replace(/^((?:\n?<p(?: [^>]*)?>)?(?:\d+\. )?)<svg[\s\S]*?<\/svg>/, '$1');

// 枠の 4 辺の値 (4 辺の位置か、2 つの outline の辺ごとの差)
interface Sides {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
type Point = [number, number];
// 線 1 本の要素 (集約の 1 本は別に持つ)。縁取りは関係の線だけ、押す帯は線を押せる図だけ、×N は 1 度でも束ねた線だけが持つ
interface EdgeElements {
    // 要素に書いてある線の形
    drawn?: Drawn;
    path: SVGPathElement;
    casing: SVGPathElement | null;
    hit: SVGPathElement | null;
    badge: SVGTextElement | null;
}
// 下線の左の端、右の端、高さ
type UnderlineEnds = [number, number, number];
// UnderlineEnds の値ごとの、要素の属性
const UNDERLINE_SIDES = [['x1'], ['x2'], ['y1', 'y2']];
// ×N の置き場: 線の上の所か、開閉の丸 (fold はノードの番号) の真ん中からの差
type PlacedBadge = BadgePlace | { fold: number; dx: number; dy: number };
// 集約の 1 本と丸の要素。hit は線を押せる図だけ
// 箱を 1 回測る間の、CSS の動きと書体
interface MeasuringNow {
    // CSS の animation か transition が動いている要素を含むノードの箱
    animated: Set<Element>;
    // そのうち、字の場所や大きさが変わる動きのあるもの (色や濃さだけの動きは、入れない)
    moving: Set<Element>;
    // 図の書体の行の高さ。初めて要るときに 1 回だけ読む
    usualRow: () => number | null;
}

interface AggregateElements {
    // 要素に書いてある線の形
    drawn?: Drawn;
    casing: SVGPathElement;
    path: SVGPathElement;
    hit: SVGPathElement | null;
    point: SVGCircleElement;
}

const rectRight = (rect: Rect): number => rect.x + rect.width;
const rectBottom = (rect: Rect): number => rect.y + rect.height;
const centerX = (rect: Rect): number => rect.x + rect.width / 2;
const hasArea = ({ width, height }: { width: number; height: number }): boolean => width > 0 && height > 0;
// 上から下の範囲のノードの開閉の丸の中心の y と、線が出る丸の下の端の y
const foldCenterY = (rect: Rect): number => rectBottom(rect) + FOLD_RADIUS * FOLD_HANG;
const foldBottomY = (rect: Rect): number => foldCenterY(rect) + FOLD_RADIUS;
// 配置の矩形の中の、ノードの箱 (横に paddingX ずつ空ける)
const boxWithin = ({ x, y, width, height }: Rect): Rect => ({ x: x + paddingX, y, width: width - paddingX * 2, height });

// 4 辺のどれかが動くときだけ矩形を作り直す (動かない辺の値を丸めで変えない)
function withSides(outline: Rect, { left, top, right, bottom }: Sides): Rect {
    if (left === outline.x && top === outline.y && right === rectRight(outline) && bottom === rectBottom(outline)) return outline;
    return { x: left, y: top, width: right - left, height: bottom - top };
}

// 矩形を含むまで広げる
const enclose = (outline: Rect, inner: Rect, margin: number): Rect =>
    withSides(outline, {
        left: Math.min(outline.x, inner.x - margin),
        top: Math.min(outline.y, inner.y - margin),
        right: Math.max(rectRight(outline), rectRight(inner) + margin),
        bottom: Math.max(rectBottom(outline), rectBottom(inner) + margin),
    });

// 点が矩形の内側にあるとみなす、辺からの最小の距離 (辺に触れるだけのものは数えない)
const TEXT_INSET = 0.5;

const meets = (a: Rect, b: Rect): boolean => a.x <= rectRight(b) && rectRight(a) >= b.x && a.y <= rectBottom(b) && rectBottom(a) >= b.y;
const isTreeLine = ({ edge }: PlacedEdge): boolean => edge.kind === 'tree';
const setDiffMark = (element: SVGElement, mark: EdgeMark | undefined): void => {
    // 変わらないときは触らない。dataset を通すと、WebKit は style の属性をその場で書き出し、差分のない図でも属性の並びが変わる
    if (element.getAttribute('data-diff') === (mark ?? null)) return;
    if (mark === undefined) delete element.dataset.diff;
    else element.dataset.diff = mark;
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
// 初めが速い緩急。押してすぐに、行き先の方へ動いたことが分かる
const easeOut = (t: number): number => 1 - (1 - t) ** 3;
const sameTransform = (a: ViewTransform, b: ViewTransform): boolean => a.x === b.x && a.y === b.y && a.k === b.k;

// これまでに作った図の数。要素の id はページの中で一意でなければならないので、図ごとに違う接頭辞を作るのに使う
let instances = 0;

export class MarkdagView {
    /** @internal */
    options: ViewOptions = {
        showIds: false,
        animate: true,
        details: 'auto',
        legend: true,
        theme: 'light',
        layoutOverride: null,
        interaction: 'view',
        dragToPan: 'primary',
    };

    // 図を置いた要素の持ち主。class と属性は、ここを通して書く
    private readonly host: Host;
    private readonly viewport: HTMLDivElement;
    private readonly legend: HTMLDivElement;
    // 要素の外 (document) に付けた操作の受け口を、破棄のときにまとめて外す
    private readonly teardown = new AbortController();
    // 表示位置の移動だけを持つ外の層。図の層 (canvas) を中に入れる
    private readonly panLayer: HTMLDivElement;
    private readonly canvas: HTMLDivElement;
    // 図の層の最初の子に敷く地。ノードの矩形と枠を囲む範囲を図の地の色で塗り、外の合成の層の中で文字と線の下を不透明にする
    // (Safari は透明な合成の層の中の文字と線を、層を使わずに描くときとわずかに違って描くため)。色は図の地と同じで、当たり判定には出ない
    private readonly ground: HTMLDivElement;
    private readonly frameLayer: SVGSVGElement;
    private readonly edgeLayer: SVGSVGElement;
    private readonly nodeLayer: HTMLDivElement;
    private readonly controlLayer: SVGSVGElement;
    private readonly panZoom: PanZoom;
    private readonly observer: ResizeObserver;

    private nodes: OutlineNode[] = [];
    // 最後に setDocument で渡された解析の結果 (getDocument が返す。モデルと対で持つ)
    private parsed: ParsedDocument | null = null;
    private model: GraphModel | null = null;
    // addHooks で足した受け口 (足した順)。外すときに見分けられるよう、足すたびに入れ物を作る
    private added: Array<{ listeners: ViewListeners }> = [];
    // コンストラクタの受け口と足した受け口を、受け口ごとに 1 つの呼び先にまとめたもの (読むたびに今の受け口から組む)
    private readonly composed: ViewHooks = this.composeHooks();
    private childrenOf = new Map<number, number[]>();
    private colorOf = new Map<number, string>();
    private folded = new Set<number>();
    private initialFolded = new Set<number>();

    // 矢印の marker の id。色ごとに 1 つ作り、文書を切り替えても使い回す。
    // 同じページにほかの図があっても、url(#id) がその図の marker (別の配色) を指さないよう、id に図ごとの接頭辞を付ける
    private markers = new Map<string, string>();
    private readonly markerPrefix = `mdag-${++instances}-arrow-`;
    // 選んでいる線 (なければ key が null)
    private edgeChoice: EdgeChoice = { key: null };
    // 選んだ線の前後の段階 (2 = 選んだ線、1 = 前後につながる線、0 = それ以外)
    private edgeLevels = new Map<string, number>();
    private nodeLevels = new Map<number, number>();
    // カーソルを重ねている線。押せることが分かるよう、選んだときと同じ太さで描く
    private hoveredEdge: string | null = null;
    // カーソルのある押す帯 (か丸) のキー。何本かの帯が重なる所では、太く描く線 (hoveredEdge) と違うことがある
    private hoveredHit: string | null = null;
    // 選んでいるグループ。枠の中のノードと、そこに出入りする線だけを残す。線は太くしない
    private groupChoice: GroupChoice = { ids: [] };
    private thicken = false;
    private elements = new Map<number, HTMLDivElement>();
    // ロゴの SVG の置き場 (ref → SVG)。入っていない ref のロゴは文字のまま描く。入れるのは setIconSvg
    private readonly iconSvgs = new IconSvgStore();
    private boxes = new Map<number, HTMLElement>();
    // ノードに今付けている飾り。付け直すときに前のものを外すために控える
    private decorations = new Map<number, HookDecoration>();
    // 文書の差し替えをまたいで引き継ぐ、ノードの中のチェックボックスの状態 (要素を作ったときに戻す)
    private carriedChecks = new Map<number, boolean[]>();
    private lastSizes = new Map<number, string>();
    // 前の配置のあとに確かめた箱の大きさ (lastSizes から変わったものだけ)。どの変化が画像によるものかを、前に確かめたときとの差で見分ける
    private readonly seenSizes = new Map<number, string>();
    // 前に確かめたときの画像。known は大きさが分かっているか、size は図に出ている大きさ
    private readonly seenImages = new WeakMap<HTMLImageElement, { known: boolean; size: string }>();
    // 続けて届く画像を待っている間だけある。timer は待ちの終わり、limit はそれより先へは延ばさない時刻
    private imageHold: { timer: number; limit: number } | null = null;
    private displayed = new Map<number, Rect>();
    private targets = new Map<number, Rect>();
    private gaps = new Map<number, number>();
    private edges: PlacedEdge[] = [];
    private frames: Frame[] = [];
    // 一部共有する枠の組で、core が outline の左の辺と右の辺を右へずらした量 (枠ごと)。
    // 描画の毎コマ outline をノードの矩形から作り直すので、配置のたびに core の outline との差を覚えて足す
    private frameShifts = new Map<Frame, { left: number; right: number }>();
    // ここから aggregateElements までは、向きつきの経路の図だけの値 (ほかの図では空のまま)。
    // ノードごとのいちばん内側の範囲の向き、集約、集約点を置くために枠を広げた量
    private nodeDirections = new Map<number, Direction>();
    private aggregates: PlacedAggregate[] = [];
    // 配置の計算が決めた線の道筋 (止まったあとの形) と、向きを書いた、親を含まない枠への入口
    private routes: Routes = NO_ROUTES;
    // 止まったあとの枠の矩形。枝の開閉の動きの間、線のずれを求めるのに使う。動かすときに初めて作る (null は作る前)
    private settledOutlines: Map<Frame, Rect | null> | null = null;
    // 今の動きで新しく現れるノード (前の図にいなかったもの)
    private entering: ReadonlySet<number> = new Set();
    // 止まったあとの線の形 (角を丸めた形)。配置のたびに、初めに描くときに作る (null は作る前)
    private settledRoutes: DrawnRoutes | null = null;
    // 線が横に出るノードと下へ出るノード。配置のたびに、初めに描くときに求める (null は求める前)
    private exits: ReturnType<MarkdagView['exitSides']> | null = null;
    // 今の配置で最後に描いた下線の要素と、そのノード。動きの間は、作り直さずに端を動かす。まだ描いていなければ null
    private underlines: Array<{ id: number; element: SVGLineElement; ends: UnderlineEnds }> | null = null;
    // 最後に描いたこまの線 (角を丸めた形)
    private drawnRoutes: DrawnRoutes = drawRoutes(NO_ROUTES);
    // ×N の置き場。線のキーで引く。道筋が替わったら、次に描くときに決め直す (null)
    private badgePlaces: Map<string, PlacedBadge> | null = null;
    // ツリーの線の、親の色で描く側
    private readonly trunks = new Trunks();
    // 線と幹を描いた順 (集約の 1 本は、このあと)
    private lineOrder: DrawnItem[] = [];
    // 最後に線の重なりを描き分けたときの、線ごとの見た目、描く順、まとまりごとのツリーの線
    private painted: { looks: Map<string, LineLook>; parts: PaintedPart[]; trunks: Map<number, Array<TrunkLook & { key: string }>>; paints: Map<string, LinePaint>; routes: DrawnRoutes } | null = null;
    // 線かグループを選んでいるか、検索をしていて、残りの線を薄くしているか。選択が替わっても、線の要素の濃さは強調を付け直すまで
    // 前のままなので、要素に付けた濃さと一緒に替える
    private dimsLines = false;
    private frameEntries: readonly FrameEntry[] = [];
    // 配置に渡した、題の 1 行目の場所 (残像の番号でも引く) と、枠のラベルの幅の控え
    private titles: ReadonlyMap<number, MeasuredTitle> = new Map();
    private readonly labelWidths = new LabelWidths();
    // 前の配置に渡した、枠のラベルの幅 (groups の並びの番号ごと)
    private labels: ReadonlyMap<number, number> = new Map();
    private frameRooms = new Map<Frame, FrameRoom>();
    // 枠ごとの、内側に含む枠 (outline を広げるときに含める枠)。room のある図だけ
    private nestedFrames = new Map<Frame, Frame[]>();
    // 止まったときの Rust の outline と描く側の式の差 (一部共有のずらしなど)。毎こまの式の outline に足す
    private frameResiduals = new Map<Frame, Sides>();
    private aggregateElements = new Map<string, AggregateElements>();
    // 線のキーごとの要素。線の層にある線の要素といつも同じにそろえる (片方にだけある要素を作らない)。
    // 描画の毎コマとホバーのたびに全部の線で引くので、線の層を探さずに済ませるために持つ
    private edgeElements = new Map<string, EdgeElements>();
    // 同じ矩形の組から作った枠の outline (1 こまの中で何度も読むので、矩形の組ごとに 1 回だけ作る)
    private outlineMemo: { rects: Map<number, Rect>; formula: Map<Frame, Rect | null>; drawn: Map<Frame, Rect | null> } | null = null;
    private graph: VisibleGraph | null = null;
    private animation = 0;
    // 表示位置を動かして見せている途中の移動。now は最後に書いた途中の表示位置で、これと違う値が書かれたら、
    // 見る人かアプリが動かしたとみなしてやめる
    private slide: { to: ViewTransform; now: ViewTransform; frame: number } | null = null;
    // 行き先を測る間だけ true。画面に出ない表示位置を外へ知らせない
    private measuring = false;
    // 次のコマに予約した大きさの確かめ
    private sizeCheck = 0;
    // LoD を使っているか (図の要素の data-lod) と、ズームの操作が止まったら外すタイマー
    private lodShown = false;
    private lodTimer = 0;
    // 地を次のコマで合わせ直す予約 (drawGround)
    private groundFrame = 0;

    // 詳細の吹き出し。開いて表示する場合と同じ引用の見た目で、タイトルのすぐ下に重ねて出す (配置は動かさない)。
    // 縮小したときにも読めるよう、キャンバスの外 (最外の要素の直下) に置き、拡大のときだけ図の倍率に合わせる
    private readonly popover: HTMLDivElement;
    private zoomScale = 1;
    private popoverNode: OutlineNode | null = null;
    // 印のクリックで開いた吹き出しは、閉じる操作をするまで出したままにする
    private popoverPinned = false;
    // 見る人の操作で開いた吹き出しか (検索が開いたものと、描き直しで出し直したものは false)
    private popoverByUser = false;
    private popoverTimer = 0;
    // 吹き出しを開くか閉じるたびに増える番号。開く途中で、アプリのコードがもう 1 度開閉したかを見分ける
    private popoverTurn = 0;
    // 最後に分かっているポインタの位置。描き直しのあとで、ポインタがまだ同じノードの上にあるかを調べるのに使う
    private pointer: { x: number; y: number } | null = null;
    // ページの上で最後にポインタが動いた (押された) 位置が、図の要素の上だったか。キーを受けるかの判定に使う
    private pointerOnRoot = false;
    // setSelection で選んだノード。まだ要素のないノードにも、要素を作るときに印を付けるため控える (文書を差し替えると空に戻す)
    private selection = new Set<number>();
    // setDropTarget で印を付けたノード (見えているノードだけ)
    private dropTarget: number | null = null;
    // 描いた枠の要素 (描いた順)。attachOverlay の { group } の相手を読むのに使う。label は枠のラベルの文字とロゴ
    private drawnFrames: Array<{ id: string; frame: Frame; outline: SVGElement; label: SVGElement[] }> = [];
    private press: Press | null = null;
    // ×N の文字の大きさを測る文字 (初めて測るときに作る) と、置き場を決めたときに測った大きさ
    private badgeRuler: SVGTextElement | null = null;
    private readonly badgeSizes = new Map<string, { top: number; width: number; height: number }>();
    // 重ね置きの層 (attachOverlay が初めて呼ばれたときに作る) と、重ねた要素 (重ねた順)
    private overlayLayer: HTMLDivElement | null = null;
    private overlays: OverlayEntry[] = [];
    // 図が動いたことの聞き手 (setMoveListener)
    private moveListener: (() => void) | null = null;
    // 図の領域、重ね置きの層 (図の領域と同じ大きさ)、重ねた要素の大きさが変わったら、親の倍率を測り直して、重ね置きを置き直す。
    // 開いている吹き出しは、前の倍率で置いたときだけ置き直す (倍率が同じなら、図の大きさが変わっても出した位置を保つ)。
    // 知らせは描く前に来るので、前の倍率で置いた位置は画面に出ない
    private readonly overlayObserver = new ResizeObserver(() => {
        if (this.overlays.length === 0 && this.popover.hidden) {
            this.knownScale = null;
            this.moveListener?.();
            return;
        }
        const { scale } = this.clientSpace();
        if (!isSameScale(scale, this.popoverScale)) this.positionPopover();
        this.placeOverlays();
    });
    // 前に測った親の倍率と、そのときの図の領域の画面の大きさ
    private knownScale: { width: number; height: number; scale: ParentScale } | null = null;
    // 吹き出しを最後に置いたときの親の倍率
    private popoverScale: ParentScale = { x: 1, y: 1 };
    // 重ね置きと吹き出しを置き直している途中か
    private placing = false;
    // 行き先のない矢印キーへの反応。描いてあるノードの位置を読む所は、反応の動きを外して読む
    private readonly pushing = new PushBack((push) => this.showPush(push));
    // 図の中の検索の聞き手と、検索が渡した印と薄さ (検索を付けていないか閉じていれば null で、見た目は変わらない)
    private searchListener: SearchListener | null = null;
    private searchMarks: SearchMarks | null = null;
    // 文書を差し替えている途中か。検索の持つ番号が前の文書のものなので、終わるまで付け直しを知らせない
    private replacing = false;
    // 前のドキュメントとの差分を出しているか。描くための値もここが持つ
    private readonly diff = new DiffState({ fadeTime: (asked) => this.fadeTime(asked), fade: (fadeMs) => this.startFade(fadeMs), end: (faded, later) => this.endDiff(faded, later) });
    // 終わっていない差し替え。途中で別のドキュメントを渡されたら、そちらのものに替わる
    private unfinished: Replacement | null = null;
    // 強調を付けるたびに増やす番号。目印を書いた所でアプリのコードが付け直したかを見分ける
    private highlights = 0;
    // 差分のためにノードに付けた印。差分を出していない図では null (薄れている間は残る)
    private marks: NodeMarks | null = null;
    // 開いている吹き出しの中の、差分の印を戻す処理
    private popoverUndo: (() => void) | null = null;
    // 差分を出している間の、消えたノードと動いたノードの元の場所 (残像)。残像のない図では null
    private ghosts: GhostLayer | null = null;
    // 図に出る変化がある差分を出している間だけの層と動き。null なら、差分のない図と同じに描く
    private drawnDiff: DrawnDiff | null = null;
    // 倍率の分け方だけを書き直している間
    private resharing = false;
    // 残像へ入る線。線の層 (edges) とは別に持ち、外へ渡さない
    private ghostEdges: PlacedEdge[] = [];
    // 差分の消した線のうち、道筋を求めて描くもの
    private goneLines: readonly ExtraLine[] = [];
    // 今離すと消える relations の線 (「始点>行き先」。setRelationsLook) と、今の図でそれに当たる線のキー
    private relationsLook: ReadonlySet<string> | null = null;
    private readonly lineLooks = new Set<string>();
    // 配置上の親。残像があるときは、残像も入る (graph のものは、ドキュメントのノードだけ)
    private layoutParents: ReadonlyMap<number, number> = new Map();
    // 受け取ったドキュメントの数
    private documents = 0;
    // 更新する側が渡した相対パスのロゴ (ref → SVG)。iconSvgs より先に見る。遅れて届いた resolveIcon の返事で替わらないよう、別に持つ
    private logos = new IconSvgStore();

    constructor(
        private readonly root: HTMLElement,
        private readonly own: ViewHooks = {},
    ) {
        addedListeners.set(this, () => this.added.map((entry) => entry.listeners));
        setSearchPort(this, this.createSearchPort());
        setDiffPort(this, this.createDiffPort());
        // 図の要素と、作るときに例外を投げうるもの (監視、パンとズーム) を先に用意する。ここで例外が出ても、図を置く要素と
        // document には何も付いておらず、前の図もそのまま生きている
        this.viewport = document.createElement('div');
        this.viewport.className = 'mdag-viewport';
        this.panLayer = document.createElement('div');
        this.panLayer.className = 'mdag-pan';
        this.canvas = document.createElement('div');
        this.canvas.className = 'mdag-canvas';
        this.ground = document.createElement('div');
        this.ground.className = 'mdag-ground';
        this.frameLayer = svgElement('svg', 'mdag-frames');
        this.edgeLayer = svgElement('svg', 'mdag-edges');
        this.nodeLayer = document.createElement('div');
        this.nodeLayer.className = 'mdag-nodes';
        this.controlLayer = svgElement('svg', 'mdag-controls');
        this.canvas.append(this.ground, this.frameLayer, this.edgeLayer, this.nodeLayer, this.controlLayer);
        this.panLayer.append(this.canvas);
        this.viewport.append(this.panLayer);
        this.popover = document.createElement('div');
        this.popover.className = 'mdag-popover';
        this.popover.hidden = true;
        this.popover.addEventListener('pointerenter', () => window.clearTimeout(this.popoverTimer));
        this.popover.addEventListener('pointerleave', () => this.scheduleHidePopover());
        // 吹き出しの詳細のダブルクリック。タグの行の上では呼ばない
        this.popover.addEventListener('dblclick', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            const node = this.popoverNode;
            if (node && target && !target.closest('.mdag-popover-tags')) this.hooks.onNodeDoubleClick?.(node, 'popover', event);
        });
        this.listenTagClicks(this.popover, () => this.popoverNode, 'popover');
        this.legend = document.createElement('div');
        this.legend.className = 'mdag-legend';
        const { signal } = this.teardown;
        // 図の領域の押下。押した所と枠を控え、押した相手を外へ知らせる。
        // ノードの中の伝搬止めより先に受ける (ノードの上の押下も位置だけは控える)
        this.viewport.addEventListener(
            'pointerdown',
            (event) => {
                this.releaseFrame();
                this.press = this.pressOf(event);
                const target = this.canvasTargetOf(event);
                if (target) this.hooks.onCanvasPointerDown?.(event, target);
            },
            { capture: true },
        );
        // 中ボタンでパンするときは、中ボタンの押下の既定の動き (自動スクロール) を止める
        this.viewport.addEventListener(
            'mousedown',
            (event) => {
                if (event.button === 1 && this.dragToPanAllows('middle')) event.preventDefault();
            },
            { capture: true },
        );
        // 枠と枠のラベルのクリックと、何もないところのクリック (閲覧では、線かグループを選んでいれば選択を解く)。
        // 枠は描くたびに作り直すので、図の領域でまとめて受ける。押した枠のクリックをほかの要素に届けないように、中の要素より先に受ける
        this.viewport.addEventListener(
            'click',
            (event) => {
                if (this.takeFrameClick(event, (id, frame) => this.clickFrame(id, event, frame))) return;
                const moved = movedFrom(this.pressBefore(event), event);
                const target = event.target instanceof Element ? event.target : null;
                if (target?.closest(OWN_CLICKS)) return;
                const frame = this.frameAt(target);
                if (frame) {
                    // 図をドラッグして動かしたときに、離した場所のグループを選んでしまわないようにする
                    if (!moved) this.clickFrame(frame.id, event, this.frameIndexOf(frame.outline));
                    return;
                }
                if (this.options.interaction !== 'edit') {
                    this.applySelectGroup(null, true);
                    this.applySelectEdge(null, true);
                }
                if (!moved) this.hooks.onCanvasClick?.(event);
            },
            { capture: true },
        );
        this.viewport.addEventListener(
            'dblclick',
            (event) => {
                if (this.takeFrameClick(event, (id, frame) => this.hooks.onFrameDoubleClick?.(id, event, frame))) return;
                const frame = this.frameAt(event.target);
                if (frame) this.hooks.onFrameDoubleClick?.(frame.id, event, this.frameIndexOf(frame.outline));
            },
            { capture: true },
        );

        this.panZoom = new PanZoom(this.viewport, SCALE_LIMITS, {
            accepts: (event) => this.startsPanZoom(event),
            moved: (transform, byInput) => this.transformMoved(transform, byInput),
        });
        // 画面の外にあるノードの入力欄へフォーカスが移ると、ブラウザが図の領域をスクロールして、ズームとパンの状態と表示がずれる。
        // スクロールの対象にならない overflow: clip を使えないブラウザのために、スクロールされたら元に戻す
        this.viewport.addEventListener('scroll', () => this.viewport.scrollTo(0, 0));

        // 親の倍率を覚えている間に図の大きさが変わったら、測り直させる
        this.overlayObserver.observe(this.viewport);

        // サイズの変化は検知にだけ使い、値は配置のやり直しの中で読み直す
        this.observer = new ResizeObserver(() => this.scheduleUpdate());
        // 箱の大きさを変えずに届いた画像も、届いたことを覚えておく (あとの文字の変化を、画像によるものと取り違えない)
        for (const type of ['load', 'error']) {
            this.nodeLayer.addEventListener(
                type,
                (event) => {
                    if (event.target instanceof HTMLImageElement) this.scheduleUpdate();
                },
                { capture: true, signal },
            );
        }

        // 遅れて届いた書体で、枠のラベルの幅が変わることがある
        document.fonts?.addEventListener(
            'loadingdone',
            () => {
                this.labelWidths.refresh();
                this.scheduleUpdate();
            },
            { signal },
        );

        this.host = new Host(root, () => this.destroy());
        setHost(this, this.host);
        // 図の中で最後に押した要素
        let pressed: EventTarget | null = null;
        for (const type of ['pointermove', 'pointerdown'] as const) {
            root.addEventListener(
                type,
                (event) => {
                    this.pointer = { x: event.clientX, y: event.clientY };
                    this.pointerOnRoot = true;
                    if (type === 'pointerdown') pressed = event.target;
                },
                { capture: true, signal },
            );
        }
        // 図の外で離すことも、パンのあとで click が来ないこともあるので、押した枠の要素を外すのは、離した知らせの次のタスクで行う
        // (click と dblclick は、そのタスクより先に届く)
        for (const type of ['pointerup', 'pointercancel'] as const) {
            document.addEventListener(
                type,
                (event) => {
                    const { press } = this;
                    if (!press?.held || press.pointerId !== event.pointerId) return;
                    window.setTimeout(() => {
                        if (this.press === press) this.releaseFrame();
                    });
                },
                { capture: true, signal },
            );
        }
        // Esc は吹き出しを閉じ、線とグループの強調を解く (GUI 編集では吹き出しだけ)。ページのほかの所で打った Esc は受けない
        document.addEventListener(
            'keydown',
            (event) => {
                if (event.key !== 'Escape' || !this.ownsKeys()) return;
                // 検索が開いている間の Esc は、検索を閉じるだけにする
                if (this.searchListener?.isOpen) return;
                this.hidePopover();
                if (this.options.interaction === 'edit') return;
                this.applySelectGroup(null, true);
                this.applySelectEdge(null, true);
            },
            { signal },
        );
        for (const type of ['pointermove', 'pointerdown'] as const) {
            document.addEventListener(
                type,
                (event) => {
                    // Shadow DOM の中の図では、ここに届く相手は外側の要素に替わっている。続けて図の要素の受け口が、図の中の操作として書き直す
                    this.pointerOnRoot = event.target instanceof Node && this.root.contains(event.target);
                    if (type === 'pointerdown') pressed = null;
                },
                { capture: true, signal },
            );
        }
        document.addEventListener(
            'pointerdown',
            (event) => {
                const inner = pressed ?? event.target;
                const target = inner instanceof Element ? inner : null;
                if (this.popoverPinned && !target?.closest('.mdag-popover, .mdag-note-mark, .mdag-search, .mdag-search-inside')) this.hidePopover();
            },
            { signal },
        );

        // 同じ要素に描いてある図は、ここで片付く。片付けの中と、前の中身を空にする間には、アプリのコードが動くことがある。
        // その中で同じ要素に別の図が描かれたら、この図は片付いているので、要素に触らない
        this.host.claim();
        if (this.host.held) root.innerHTML = '';
        if (!this.host.held) return;
        root.append(this.viewport, this.popover, this.legend);
        // class を付けるのは最後。その変化を見張るアプリのコードが、ここで同じ要素に別の図を描いても、この図の要素が残らないように
        this.host.setClass('markdag', true);
    }

    // 図が片付いたか (destroy を呼んだか、同じ要素に別の図が描かれた)。片付いた図は、描かず、onDestroy のほかは何も知らせない
    /** @internal */
    get destroyed(): boolean {
        return this.teardown.signal.aborted;
    }

    // 受け口の呼び先
    private get hooks(): ViewHooks {
        return this.destroyed ? NO_HOOKS : this.composed;
    }

    // コンストラクタの受け口のあとに呼ぶ受け口を足す。戻り値の関数で外す (何度呼んでもよい)。destroy で全部外れる。
    // decorateNode は渡されても使わない
    addHooks(listeners: ViewListeners): () => void {
        const entry = { listeners };
        this.added = [...this.added, entry];
        return () => {
            this.added = this.added.filter((item) => item !== entry);
        };
    }

    // 受け口ごとに、読んだ時点の受け口から呼び先を組む口を持つ入れ物。decorateNode はコンストラクタのものだけ
    private composeHooks(): ViewHooks {
        const composed: ViewHooks = {};
        for (const name of Object.keys(LISTENER_KINDS) as ListenerName[]) {
            Object.defineProperty(composed, name, { enumerable: true, get: () => this.listenerOf(name) });
        }
        Object.defineProperty(composed, 'decorateNode', { enumerable: true, get: () => this.own.decorateNode?.bind(this.own) });
        return composed;
    }

    // 1 つの受け口の呼び先。どれも持たなければ undefined (呼ばない)。それぞれ持ち主のメソッドとして呼ぶ
    private listenerOf(name: ListenerName): Listener | undefined {
        const owners = [this.own, ...this.added.map((entry) => entry.listeners)].flatMap((holder) => {
            const listener = holder[name];
            return typeof listener === 'function' ? [{ holder, listener: listener as Listener }] : [];
        });
        if (owners.length === 0) return undefined;
        // 途中の受け口が図を片付けたら、残りは呼ばない。取りやめを聞く途中なら、残りに聞けていないので取りやめる
        if (LISTENER_KINDS[name] === 'before') return (...args) => owners.every(({ holder, listener }) => listener.apply(holder, args) !== false && !this.destroyed);
        return (...args) => {
            for (const { holder, listener } of owners) if (!this.destroyed) listener.apply(holder, args);
        };
    }

    // fit が false のとき (編集による再描画) は、今のズームとパンを保つ。
    // 木の形と、文書が指定する初期の開閉の両方が前と同じなら、利用者が変えた開閉の状態も保つ。
    // diff (prepareViewDiff で作る) を渡すと、前のドキュメントとの差分を出す。省くと差分のない図になる
    setDocument(parsed: ParsedDocument, model: GraphModel, fit = true, diff: ViewDiff | null = null): void {
        if (this.destroyed) return;
        this.diff.dropRequest();
        // 検索の印は前の文書の番号と範囲なので、新しい要素には付けない (付け直すのは、終わりの知らせを受けた検索)
        this.searchMarks = null;
        this.replacing = true;
        const { documents, unfinished } = this;
        const earlier = this.parsed === parsed ? unfinished : null;
        const current: Replacement = {
            stage: 'closing',
            popover: this.popoverNode ? { id: this.popoverNode.id, pinned: this.popoverPinned } : (earlier?.popover ?? null),
            isSameShape: earlier?.isSameShape ?? true,
            keepsFold: earlier?.keepsFold ?? true,
        };
        this.unfinished = current;
        try {
            this.replaceDocument(parsed, model, fit, diff, current);
        } finally {
            // 受け取ったあとなら、外側の差し替えはもう続かない
            this.unfinished = this.documents === documents ? unfinished : null;
        }
    }

    // 差し替えの手順。アプリのコードは、受け口のほか、ノードの中のカスタム要素と、図を置いた要素の属性の変化からも動く。
    // 動いたあとは、図が別の setDocument に替わっていないかを必ず見て、替わっていたら続けない (描くのは替えた側が済ませている)。
    // 新しいドキュメントの控えは、アプリのコードの動かない所で全部まとめて替える
    private replaceDocument(parsed: ParsedDocument, model: GraphModel, fit: boolean, diff: ViewDiff | null, current: Replacement): void {
        const isStale = this.watchDocument();
        this.hidePopover();
        // 閉じた知らせの受け口が、図を片付けたか、もっと新しい文書に替えた
        if (isStale()) return;
        this.hoveredEdge = this.hoveredHit = null;
        // 前の図から引き継ぐ値は、前のノードを外す前に読む。外す途中のアプリのコードは、図を替えずに値だけを変えることがある
        const sameShape =
            parsed.nodes.length === this.nodes.length && parsed.nodes.every((node, index) => node.parent === this.nodes[index]?.parent);
        // 強調は、木の形が同じなら保つ。強調したまま中のタスクを切り替えても消えないようにするため
        // (タスクの切り替えは原文の書き換えになり、ここを通る)。残っているかどうかは配置のあとに確かめる
        const dropped: DroppedChoice = { edge: null, group: null };
        if (!sameShape) {
            if (this.selectedEdge !== null) dropped.edge = this.edgeChoice = { key: null };
            if (this.selectedGroup !== null) dropped.group = this.groupChoice = { ids: [] };
        }
        const previousInitial = this.initialFolded;
        const previousFolded = this.folded;
        const checks: Map<number, boolean[]> = sameShape ? this.collectChecks(parsed.nodes) : new Map();
        // 選択と付け替え先の印は文書ごとのもの。差し替えたら外す (選び直すのは呼び出し側)
        this.selection = new Set();
        this.dropTarget = null;
        // 全体表示は、描く途中のコードが別の文書に替えていても行う (替えた側の描き直しは、まだ合わせていない表示位置を保つことがある)
        const leave = (): void => {
            if (fit && !this.destroyed) this.fit();
        };
        const giveUp = (): void => {
            this.announceDropped(dropped);
            leave();
        };
        this.observer.disconnect();
        cancelAnimationFrame(this.animation);
        current.stage = 'emptied';
        removeChildren(this.nodeLayer);
        if (isStale()) return giveUp();
        this.dropDiffLayers();
        if (isStale()) return giveUp();

        this.carriedChecks = checks;
        for (const layer of [this.frameLayer, this.controlLayer]) layer.innerHTML = '';
        this.drawnFrames = [];
        for (const element of [...this.edgeLayer.children]) if (!element.matches('marker')) element.remove();
        // 線と集約の要素は控えにあれば作り直さないので、DOM から外したら控えも空にする
        this.edgeElements.clear();
        this.aggregateElements.clear();
        this.lineLooks.clear();
        this.relationsLook = null;
        this.elements.clear();
        this.boxes.clear();
        this.decorations.clear();
        this.lastSizes.clear();
        this.seenSizes.clear();
        this.labelWidths.clear();
        this.trunks.clear();
        this.routes = NO_ROUTES;
        this.settledRoutes = null;
        this.exits = null;
        this.underlines = null;
        this.painted = null;
        this.drawnRoutes = drawRoutes(NO_ROUTES);
        this.displayed.clear();
        this.drawGround(this.displayed);

        // 押した枠は前の文書のものなので、新しい文書のどの枠にも当たらないようにする
        if (this.press?.frame && this.parsed !== parsed) this.press.frame.members = [];
        this.nodes = parsed.nodes;
        this.parsed = parsed;
        this.model = model;
        this.documents += 1;
        this.diff.replace(diff);
        this.marks = diff === null ? null : this.createMarks(diff, model);
        this.diff.limitTo(this.drawnPart());
        this.ghosts = diff === null || this.marks === null ? null : this.createGhosts(diff, this.marks);
        this.childrenOf = new Map(parsed.nodes.map((node) => [node.id, []]));
        for (const node of parsed.nodes) if (node.parent !== null) this.childrenOf.get(node.parent)?.push(node.id);
        this.assignColors();
        this.initialFolded = this.computeInitialFold(initialExpandLevelOf(parsed.frontmatter));
        const sameInitial =
            previousInitial.size === this.initialFolded.size && [...previousInitial].every((id) => this.initialFolded.has(id));
        const keepsFold = sameShape && sameInitial && !fit;
        // 保つときは同じ Set のままにする。差し替えの前に始まった開閉の操作が、自分の開閉が残っていると分かるように
        this.folded = keepsFold ? previousFolded : new Set(this.initialFolded);
        current.stage = 'received';
        current.isSameShape &&= sameShape;
        current.keepsFold &&= keepsFold;

        const isOver = this.watchDocument();
        for (const step of [() => this.syncDrawnLayers(), () => this.applyDetailsMode()]) {
            step();
            if (isOver()) return giveUp();
        }
        this.syncLegend();
        this.update(false, dropped);
        leave();
        if (isOver()) return;

        // 開いていた吹き出しは、同じノードが描き直しのあとにも見えていれば、出したままにする。タスクの項目をクリックすると
        // 原文の書き換えで描き直しになり、そのたびに消えて出直すと、ちらついて見える。隠すのも出し直すのも同じ処理の中なので、
        // 画面には消えた状態が出ない。重ねて開いた吹き出しは、ポインタがまだそのノードの上にあるときだけ残す
        const { popover: shown } = current;
        const kept = shown && current.isSameShape ? this.nodes[shown.id - 1] : undefined;
        if (kept && this.hasPopoverBody(kept) && this.boxes.has(kept.id) && (shown?.pinned || this.isPointerOver(kept.id))) {
            this.showPopover(kept, shown?.pinned ?? false, false, isOver);
        }
        if (isOver()) return;
        // 描くノードのない文書では描画を通らないので、重ねた要素の相手がなくなったことをここで反映する
        this.placeOverlays();
        if (isOver()) return;
        this.replacing = false;
        this.searchListener?.redrawn({ kept: current.keepsFold, popover: shown?.id ?? null });
    }

    // 差分を既読にする。fadeMs をかけて印を薄れさせ、差分のない図に戻す (表示位置と開閉は保ち、ノードは作り直さない)。
    // 渡さなければ 1500 で、大きな図ではすぐ消す。0 以下か有限の数でなければ、薄れさせない。どちらも、始めるのは呼んだ側のコードが終わってから (呼んだ直後は、まだ前の図のまま)。
    // 返す Promise は、戻ったとき、途中で文書が替わったとき、図が片付いたときに解決する。
    // 始まるのを待っている間か、薄れている間にもう 1 度呼ぶと同じ Promise を返し、長さは変えない (0 なら、そこで戻す)。
    // 文書を差し替える途中に呼ばれたら、これから出す差分を既読にする
    clearDiff(fadeMs?: number): Promise<void> {
        return this.diff.clear(fadeMs);
    }

    // 図に出した変化がないか、動きを減らす設定なら、薄れさせずに戻す。ロゴが文字に戻って、出した変化がこれからなくなるときも同じ。
    // 呼ぶ側が長さを決めていなければ、描いているノードと残像の数で決める
    private fadeTime(asked: number | null): number {
        const part = this.drawnPart();
        if (this.drawnDiff?.motion.isReduced !== false || part === null || !hasDrawnChange(part)) return 0;
        return asked ?? (this.measuredIds().size > MOST_FADING ? 0 : FADE_MS);
    }

    // 印を薄れさせ始める。見た目は CSS が時間をかけて動かし、足した線の下の図の線は、ここで元の色に戻す
    private startFade(fadeMs: number): void {
        for (const area of [this.viewport, this.popover]) area.style.setProperty(FADE_TIME, `${fadeMs}ms`);
        this.drawnDiff?.lineBlur.fade(fadeMs);
        this.marks?.fade();
        this.ghosts?.fade();
        this.syncEdgeElements();
        // 図を置いた要素の属性の変化でもアプリのコードが動くので、最後に付ける
        this.host.setAttribute('data-diff-fading', '');
    }

    // 出している差分。出していない間と、既読にしたあと (薄れている間を含む) は null
    getDiff(): DocumentDiff | null {
        return this.diff.unread?.diff ?? null;
    }

    // 出している差分のうち、今の開閉と、詳細とタグの見せ方で、図に見えているものと隠れているもの。null は getDiff と同じ
    getVisibleDiff(): VisibleDiff | null {
        const { unread } = this.diff;
        return unread === null ? null : this.seenOf(unread.diff);
    }

    private seenOf(diff: DocumentDiff): VisibleDiff {
        const hiddenIn = (hides: (node: OutlineNode) => boolean): number[] => this.nodes.filter(hides).map((node) => node.id);
        return visibleDiff(diff, {
            nodes: this.nodes,
            // folded は、ドキュメントに子のあるノードだけ。残像しか子のないノードは閉じられない (配置にも同じものを渡す)
            folded: [...this.folded],
            detailsHidden: hiddenIn((node) => this.detailsModeOf(node) !== 'always'),
            tagsHidden: hiddenIn((node) => {
                const mode = this.tagModeOf(node);
                return mode === 'never' || (mode !== 'always' && this.detailsModeOf(node) !== 'always');
            }),
        });
    }

    // 差分が消えたあとの図に戻す。差分だけで開いていた吹き出しは閉じ、そのことは片付けを全部済ませたあとに知らせる (later)。
    // 途中の受け口が別の文書に替えたら、番号は別のノードを指すので知らせない。
    // 時間をかけて薄れさせたとき (faded) は、残像と消えた文字の分を詰める配置も動かす
    private endDiff(faded: boolean, later: (announce: () => void) => void): void {
        const isOver = this.watchDocument();
        const { marks, popoverNode } = this;
        const animate = faded && this.options.animate && this.drawnDiff?.motion.isReduced === false;
        this.marks = null;
        let isDrawn = false;
        const steps = [
            () => {
                const closed = popoverNode !== null && !this.hasPopoverBody(popoverNode) ? this.closePopover() : null;
                if (closed === null) return;
                later(() => {
                    if (!isOver() && this.popoverNode === null) this.hooks.onDetailsHide?.(closed.node, closed.pinned);
                });
            },
            () => this.clearPopoverMarks(),
            () => marks?.end(),
            () => this.dropDiffLayers(),
            () => finishFades(this.nodeLayer),
            () => {
                this.update(animate);
                isDrawn = true;
            },
            // 配置を知らせる受け口が例外を投げると、描く手前で止まる。残像の分が空いたままにならないよう、決まった配置を描く
            () => {
                if (isDrawn) return;
                this.animateToTargets(false);
                this.askRepaint();
            },
        ];
        // 途中のアプリのコードが文書を替えたか、図を片付けたら、残りはどれも前の文書のもの
        runAll(
            steps.map((step) => () => {
                if (!isOver()) step();
            }),
        );
    }

    // ノードの要素に付けた変化の種類。下線と開閉の丸を、ノードと同じ見た目にするのに使う
    private diffStatusOf(id: number): string | undefined {
        return this.drawnDiff === null ? undefined : this.elements.get(id)?.dataset.diff;
    }

    private createMarks(diff: ViewDiff, model: GraphModel): NodeMarks {
        return new NodeMarks(diff, model, {
            changeOf: (id) => this.diff.nodeOf(id),
            isShown: () => this.diff.shown !== null,
            icons: () => this.iconContext(),
            svgOf: (ref) => this.iconSvgs.get(ref),
        });
    }

    // 配置を外の関数が決める図 (layoutOverride) では、残像の置き場所が決まらないので出さない (update が隠す)
    private createGhosts(diff: ViewDiff, { baseIcons }: NodeMarks): GhostLayer | null {
        const plan = this.model ? planGhosts(diff, this.nodes, this.model) : null;
        if (plan === null) return null;
        const layer = new GhostLayer(plan, {
            model: diff.base.model,
            icons: baseIcons,
            applyModes: ({ node }, element) => this.applyNodeModes(node, element),
            stacksTags: this.stacksTags(),
            observe: (box) => this.observer.observe(box),
            unobserve: (box) => this.observer.unobserve(box),
            onImage: () => this.scheduleUpdate(),
        });
        this.nodeLayer.before(layer.element);
        return layer;
    }

    private createLines(diff: ViewDiff): DiffLines {
        const lines = new DiffLines(diff, `${this.markerPrefix}diff-`, {
            changeOf: (id) => this.diff.nodeOf(id),
            isShown: () => this.diff.shown !== null,
        });
        this.edgeLayer.after(lines.element);
        return lines;
    }

    private createDrawnDiff(diff: ViewDiff): DrawnDiff {
        const copies = diff.diff.nodes.some(({ move }) => move) ? new MoveCopies() : null;
        const pulses = new PulseLayer();
        this.nodeLayer.after(pulses.element, ...(copies === null ? [] : [copies.element]));
        const lineBlur = new LineBlur(`${this.markerPrefix}diff-blur`, this.viewport);
        this.ground.before(lineBlur.element);
        return {
            lines: this.createLines(diff),
            copies,
            pulses,
            lineBlur,
            raster: new RasterScale(() => this.reshareScale()),
            motion: new RepeatingMotion([this.viewport, this.popover], () => this.showMotion(this.displayed, this.animation === 0)),
            baseGroups: new Set([...diff.base.model.groupsOf.values()].flat()),
        };
    }

    // 出している差分のうち、今のロゴの絵で図に出る変化。出していない間と、薄れている間は null
    private drawnPart(): DocumentDiff | null {
        const { shown } = this.diff;
        return shown === null || this.marks === null ? null : drawnPartOf(shown.diff, this.marks.canDraw);
    }

    // 図の要素の目印と、差分の線、動きを、図に出る変化があれば始め、なければ外す
    private syncDrawnLayers(): void {
        const { shown: diff, part } = this.diff;
        if (diff === null || part === null || !hasDrawnChange(part)) return this.dropDrawnLayers();
        if (this.drawnDiff !== null) return;
        this.drawnDiff = this.createDrawnDiff(diff);
        this.drawnDiff.raster.follow(this.getTransform().k);
        this.reshareScale();
        // 図を置いた要素の属性の変化でもアプリのコードが動くので、層をそろえたあとに付ける
        this.host.setAttribute('data-diff', '');
    }

    // ロゴの絵が届くか文字に戻ると、図に出る変化が増えたり減ったりする。替わっていれば、その分の印と層をそろえて true を返す
    // (大きさと件数が替わるので、続けて配置する)。続けて届くロゴを 1 回にまとめるよう、届いたときではなく配置の前に呼ぶ
    private syncDrawnDiff(): boolean {
        const { marks } = this;
        if (marks === null) return false;
        const [before, after] = [this.diff.part, this.drawnPart()];
        if (before === null || after === null) return false;
        const changed = differingNodes(before, after);
        if (changed.size === 0) return false;
        this.diff.limitTo(after);
        for (const id of changed) {
            const element = this.elements.get(id);
            const box = this.boxes.get(id);
            if (element && box) marks.node(id, element, contentParts(box));
        }
        for (const { line, id } of this.tagLines()) if (changed.has(id)) this.redrawTagLine(line, id);
        const shown = this.popoverNode;
        const details = this.popover.querySelector<HTMLElement>('.mdag-details');
        if (shown && details && changed.has(shown.id) && this.detailsInPopover(shown)) marks.popoverLogos(shown.id, details);
        this.syncDrawnLayers();
        return true;
    }

    // 差分のための層を全部外す。図を片付けるときも、ここを通る
    private dropDiffLayers(): void {
        const { ghosts } = this;
        this.ghosts = null;
        this.ghostEdges = [];
        this.goneLines = [];
        runAll([() => ghosts?.remove(), () => this.dropDrawnLayers()]);
    }

    // 図に出る変化があるときだけの、図の要素の目印と、差分の線、動きの層を外す
    private dropDrawnLayers(): void {
        const { drawnDiff } = this;
        this.drawnDiff = null;
        const parts = drawnDiff === null ? [] : [drawnDiff.lines, drawnDiff.copies, drawnDiff.pulses, drawnDiff.lineBlur, drawnDiff.raster, drawnDiff.motion];
        runAll([
            ...parts.map((part) => () => part?.remove()),
            () => {
                if (drawnDiff === null) return;
                this.reshareScale();
                this.ground.style.removeProperty('transform-origin');
            },
            () => {
                for (const area of [this.viewport, this.popover]) area.style.removeProperty(FADE_TIME);
                // 図を置いた要素の属性の変化でもアプリのコードが動く。そこで文書が替わったら、残りは新しい差分の目印
                const isOver = this.watchDocument();
                for (const name of ['data-diff', 'data-diff-yield', 'data-diff-fading']) {
                    if (isOver()) return;
                    this.host.setAttribute(name, null);
                }
            },
        ]);
    }

    // 移動のコピーと、増えたものに重ねる色を、今描いてある場所と見た目に合わせる。配置が動いている間は隠す。
    // 動きを減らす設定では、どちらも作らない
    private showMotion(rects: Map<number, Rect>, settled: boolean): void {
        if (this.drawnDiff === null) return;
        const { lines, copies, pulses, motion } = this.drawnDiff;
        if (!settled) {
            pulses.hide();
            return copies?.hide();
        }
        const { isReduced } = motion;
        const { k } = this.panZoom.transform;
        const { scale } = this.clientSpace();
        this.pushing.aside(() => pulses.show(isReduced ? [] : [...rects.keys()].flatMap((id) => this.elements.get(id) ?? []), this.frameLayer.getBoundingClientRect(), { x: k * scale.x, y: k * scale.y }));
        copies?.show(
            isReduced ? [] : lines.moves.flatMap(({ ghost, node }) => {
                const [from, to] = [rects.get(ghost), rects.get(node)].map((rect) => (rect ? boxWithin(rect) : undefined));
                const body = this.elements.get(node);
                return from && to && body ? [{ node, body, box: to, path: movePath(from, to, this.directionOf(node)) }] : [];
            }),
        );
    }

    private createDiffPort(): DiffPort {
        const documents = (): number => this.documents;
        const isFading = (): boolean => this.diff.isFading;
        const isRead = (): boolean => this.diff.isRead;
        return {
            get documents() {
                return documents();
            },
            get isFading() {
                return isFading();
            },
            get isRead() {
                return isRead();
            },
            afterClear: (run) => this.diff.afterClear(run),
            setLogos: (logos) => {
                this.logos = new IconSvgStore();
                for (const [ref, svg] of Object.entries(logos)) this.logos.set(ref, svg);
            },
        };
    }

    // 描いている途中の受け口が、図を片付けたか、文書を替えたかを見る関数。要素は渡されるたびに作り直すので、
    // 同じ parsed と model を渡し直したときも、替わったとみなす
    private watchDocument(): () => boolean {
        const { documents } = this;
        return () => this.destroyed || this.documents !== documents;
    }

    // 最後に setDocument で渡された解析の結果とモデル (渡されたものそのもの)。まだ渡されていなければ null
    getDocument(): ViewDocument | null {
        return this.parsed && this.model ? { parsed: this.parsed, model: this.model } : null;
    }

    // ノードの中に HTML で直接書かれたチェックボックスの状態は、原文ではなく画面の要素だけが持つ。文書を差し替えると
    // 要素を作り直すので、内容が前と同じノードの状態を控えておく。まだ要素を作っていないノードは、前に控えたものを持ち越す
    private collectChecks(next: OutlineNode[]): Map<number, boolean[]> {
        const carried = new Map<number, boolean[]>();
        for (const node of next) {
            const before = this.nodes[node.id - 1];
            if (!before || withoutLeadingIcon(before.html) !== withoutLeadingIcon(node.html) || before.details !== node.details) continue;
            const box = this.boxes.get(node.id);
            const checks = box ? [...box.querySelectorAll<HTMLInputElement>(CHECKABLE)].map((input) => input.checked) : this.carriedChecks.get(node.id);
            if (checks && checks.length > 0) carried.set(node.id, checks);
        }
        return carried;
    }

    private restoreChecks(id: number, box: HTMLElement): void {
        const checks = this.carriedChecks.get(id);
        this.carriedChecks.delete(id);
        const inputs = [...box.querySelectorAll<HTMLInputElement>(CHECKABLE)];
        if (!checks || checks.length !== inputs.length) return;
        inputs.forEach((input, index) => (input.checked = checks[index] ?? input.checked));
    }

    private isPointerOver(id: number): boolean {
        const hit = this.pointer ? elementAt(this.root, this.pointer.x, this.pointer.y) : null;
        return hit !== null && (this.boxes.get(id)?.contains(hit) ?? false);
    }

    // ポインタが、図の中で最後に動いた (押された) 所にいるままか。1 px に満たない違いは、位置の丸め方の違いとみなす
    private isPointerStill({ clientX, clientY }: PointerEvent): boolean {
        return this.pointer !== null && Math.abs(clientX - this.pointer.x) < 1 && Math.abs(clientY - this.pointer.y) < 1;
    }

    // パンとズームを始める入力か (ホイールの 1 回、押下、指が触れるたびに聞かれる)。ホイールはいつでも通す (ctrl つきのピンチを含む)。
    // ctrl つきの押下は通さない。ボタンの押下は dragToPan に従い、指の押下はいつでも通す。
    // GUI 編集では、ノードの箱の上の主ボタンと指の押下はパンにしない (中ボタンは dragToPan に従って通す)
    private startsPanZoom(event: MouseEvent | WheelEvent | TouchEvent): boolean {
        if (event.type === 'wheel') return true;
        if (event.ctrlKey) return false;
        if (event instanceof MouseEvent) {
            if (event.button === 1) return this.dragToPanAllows('middle');
            if (event.button !== 0 || !this.dragToPanAllows('primary')) return false;
        }
        const onBox = event.target instanceof Element && event.target.closest('.mdag-box') !== null;
        return !(onBox && this.options.interaction === 'edit');
    }

    // 何もないところのドラッグでパンするボタンか。middle と both のほかは primary として扱う
    private dragToPanAllows(button: 'primary' | 'middle'): boolean {
        const { dragToPan } = this.options;
        if (dragToPan === 'both') return true;
        return dragToPan === 'middle' ? button === 'middle' : button === 'primary';
    }

    // キーを受けるか。フォーカスが図の要素の中にあるか、フォーカスがどこにもなく (body か null) 最後のポインタの位置が図の上にあるとき。
    // 図の外の入力欄で打ったキーと、同じページのほかの図に向けたキーを受けない
    /** @internal */
    ownsKeys(): boolean {
        return isFocusNowhere() ? this.pointerOnRoot : this.root.contains(focusedIn(this.root));
    }

    // 図が頁に出ているか。片付けずに同じ要素へ描き直された前の図、頁から外した図、display: none の中の図は false
    private isOnPage(): boolean {
        const { width, height } = this.viewport.getBoundingClientRect();
        return this.root.contains(this.viewport) && width > 0 && height > 0;
    }

    // 図の領域の押下の相手。ノードの箱と開閉の円は null (図の領域の押下として扱わない)。枠は押せるもの (data-group を持つもの) だけ。
    // 押下を先に受けたもの (GUI 編集の入力を決めるなど) が図を描き直すと、押した枠の要素はもう図の中にない。
    // そのときだけ、要素に残っている data-group で見分ける
    private canvasTargetOf(event: PointerEvent): CanvasTarget | null {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('.mdag-box, .mdag-fold')) return null;
        const hit = target?.closest<SVGElement>('.mdag-edge-hit, .mdag-aggregate-point[data-pressable]');
        const own = hit?.dataset.key ?? null;
        const key = own !== null && hit?.matches('.mdag-edge-hit') ? this.pickAt(event, own) : own;
        const edge = hit ? this.find(key) : undefined;
        if (edge && key !== null && this.aggregateByKey(key)) return { kind: 'edge', edge, aggregate: key };
        if (edge) return { kind: 'edge', edge };
        const id = target === null || this.viewport.contains(target) ? this.frameAt(target)?.id : target.closest<SVGElement>('[data-group]')?.dataset.group;
        return id === undefined ? { kind: 'blank' } : { kind: 'frame', id };
    }

    // target が、描いてある押せる枠 (枠の線と、名前とロゴの中) のどれのものか。どれでもなければ undefined。
    // 印の属性では見分けない (図を置いた要素やその祖先に、アプリが同じ名前の属性を付けていることがある)
    private frameAt(target: EventTarget | null): (typeof this.drawnFrames)[number] | undefined {
        if (!(target instanceof Node) || !this.framesPressable()) return undefined;
        return this.drawnFrames.find(({ outline, label }) => [outline, ...label].some((part) => part.contains(target)));
    }

    private pressOf({ clientX: x, clientY: y, pointerId, target }: PointerEvent): Press {
        const drawn = this.frameAt(target);
        if (!drawn) return { x, y, pointerId, frame: null, held: null };
        const held = [drawn.outline, ...drawn.label].find((part) => part.contains(target as Node)) ?? null;
        return { x, y, pointerId, frame: { id: drawn.id, members: drawn.frame.members }, held };
    }

    // 押した枠の要素を残すのをやめる。描き直しで隠して残していたら外す
    private releaseFrame(): void {
        const held = this.press?.held;
        if (!this.press || !held) return;
        this.press.held = null;
        if (!held.hasAttribute('data-group')) held.remove();
    }

    // click と dblclick のもとになった押下。スクリプトからのクリックには、もとになった押下がない
    private pressBefore(event: MouseEvent): Press | null {
        return event.detail === 0 ? null : this.press;
    }

    // 枠を押して動かさずに離したクリックなら、押した枠を heard に渡して true を返す。押している間の描き直しで、離した所には
    // 別のものが来ていることがあるので、クリックの相手は見ずに、そこにある要素にも届けない。
    // 押した枠がなくなっていたら、何も起こさない (別の枠には替えない)。押している間の開閉でメンバーは増え減りするので、
    // 同じグループで、押したときのメンバーを 1 つでも含む枠を、押した枠とみなす
    private takeFrameClick(event: MouseEvent, heard: (id: string, frame: number) => void): boolean {
        const press = this.pressBefore(event);
        if (!press?.frame || movedFrom(press, event)) return false;
        const { id, members } = press.frame;
        if (event.target instanceof Element && event.target.closest(OWN_CLICKS)) {
            event.stopPropagation();
            event.preventDefault();
        }
        const frames = this.framesPressable() ? this.drawnFrames.filter((drawn) => drawn.id === id) : [];
        const index = frames.findIndex(({ frame }) => frame.members.some((member) => members.includes(member)));
        if (index !== -1) heard(id, index);
        return true;
    }

    private clickFrame(id: string, event: MouseEvent, frame: number): void {
        if (this.options.interaction !== 'edit') this.applySelectGroup(this.selectedGroup === id ? null : id, true);
        this.hooks.onFrameClick?.(id, event, frame);
    }

    // 線を押す帯を置くか。文書が markdag.edgeHighlight: false を指定していれば置かない。GUI 編集では文書の指定によらず置く
    private edgesPressable(): boolean {
        return this.model?.edgeHighlight !== false || this.options.interaction === 'edit';
    }

    // 枠を押せるようにするか (枠の要素に data-group を付けるか)。線の帯と同じく、GUI 編集では文書の指定 (groupHighlight) によらない
    private framesPressable(): boolean {
        return this.model?.groupHighlight !== false || this.options.interaction === 'edit';
    }

    // 操作の切り替えの目印。既定の値 (view と primary) では付けない (閲覧の図の DOM を変えない)
    private applyInteractionMarks(): void {
        const { interaction, dragToPan } = this.options;
        this.host.setAttribute('data-interaction', interaction === 'edit' ? 'edit' : null);
        this.host.setAttribute('data-drag-to-pan', dragToPan === 'middle' || dragToPan === 'both' ? dragToPan : null);
    }

    setOptions(options: Partial<ViewOptions>): void {
        const wasEditing = this.options.interaction === 'edit';
        this.options = { ...this.options, ...options };
        this.applyInteractionMarks();
        // パンのボタンだけの切り替え (道具や Space の切り替えのたびに起きる) では、配置をやり直さない
        const keys = Object.keys(options);
        if (keys.length > 0 && keys.every((key) => key === 'dragToPan')) return;
        this.nodeLayer.classList.toggle('show-ids', this.options.showIds);
        this.host.setClass('markdag-dark', this.options.theme === 'dark');
        this.applyDetailsMode();
        this.syncLegend();
        // タグの分け方は interaction で変わるので、切り替えたら描いてあるタグを作り直す (線の帯と枠は配置のやり直しで作り直す)
        if (wasEditing !== (this.options.interaction === 'edit')) this.refillTags();
        const held = this.searchListener?.member ?? null;
        if (this.nodes.length > 0) {
            if (held === null) this.update(this.options.animate);
            else this.redrawInPlace(held, () => this.update(false), { nodes: this.options.animate && this.options.layoutOverride === null, view: false });
        }
        this.searchListener?.restyled();
    }

    // 図を片付ける。2 回目からは何もしない。同じ要素に別の図が描かれたときも、ここを通る。
    // 受け口の onDestroy は、図の要素がまだあるうちに呼ぶ。アプリのコードが動くのはコンストラクタの受け口の中だけなので、足した受け口
    // (図のまわりの部品) と検索が図を置いた要素に付けたものを、先に外しておく (アプリがその中で同じ要素に新しい図を描いても、
    // あとから古い図の片付けがその目印を消さないように)。
    // 途中で例外が出ても最後まで片付け、最初の例外を投げる
    destroy(): void {
        if (this.destroyed) return;
        this.teardown.abort();
        runAll([
            () => this.panZoom.destroy(),
            ...this.added.map(
                ({ listeners }) =>
                    () =>
                        listeners.onDestroy?.(),
            ),
            () => {
                const search = this.searchListener;
                this.searchListener = null;
                setSearchPort(this, null);
                this.searchMarks = null;
                search?.destroyed();
            },
            () => this.own.onDestroy?.(),
            () => this.stopAll(),
            // 要素の持ち主が替わっていれば、中身も目印も新しい図のもの
            () => {
                if (!this.host.held) return;
                this.root.innerHTML = '';
                this.host.release();
            },
        ]);
    }

    // 監視、重ねた要素、予約したコマとタイマーを外す
    private stopAll(): void {
        this.added = [];
        this.observer.disconnect();
        this.overlayObserver.disconnect();
        this.moveListener = null;
        for (const entry of this.overlays) this.detachOverlay(entry);
        this.overlayLayer = null;
        cancelAnimationFrame(this.animation);
        this.pushing.cancel();
        cancelAnimationFrame(this.sizeCheck);
        this.endImageHold();
        this.stopSlide();
        cancelAnimationFrame(this.groundFrame);
        window.clearTimeout(this.popoverTimer);
        window.clearTimeout(this.lodTimer);
        this.diff.dispose();
        this.marks = null;
        this.dropDiffLayers();
    }

    expandAll(): void {
        this.folded = new Set();
        this.commitFold(false, this.options.animate, true);
    }

    resetFold(): void {
        this.folded = new Set(this.initialFolded);
        this.commitFold(false, this.options.animate, true);
    }

    // 閉じているノードの id (昇順)
    getFolded(): number[] {
        return [...this.folded].sort((a, b) => a - b);
    }

    // 開閉の状態を、指定のとおりに置き換える。今の文書にない id と、子のないノードの id は捨てる。
    // 文書を差し替えると開閉は初期の状態に戻ることがあるので、保っておいた状態を戻すのに使う
    setFolded(ids: Iterable<number>): void {
        const next = this.branchesIn(ids);
        if (sameSet(next, this.folded)) return;
        this.folded = next;
        this.commitFold(false, this.options.animate);
    }

    private branchesIn(ids: Iterable<number>): Set<number> {
        return new Set([...ids].filter((id) => (this.childrenOf.get(id) ?? []).length > 0));
    }

    // 指定のノードが閉じた枝の中にあれば、見えるところまで祖先を開く。表示位置は動かさない
    revealNode(id: number): void {
        if (this.unfoldAncestors(id)) this.commitFold(false, this.options.animate);
    }

    private unfoldAncestors(id: number): boolean {
        const next = new Set(this.folded);
        for (let parent = this.nodes[id - 1]?.parent ?? null; parent !== null; parent = this.nodes[parent - 1]?.parent ?? null) next.delete(parent);
        if (next.size === this.folded.size) return false;
        this.folded = next;
        return true;
    }

    // 開閉の状態を新しい Set に替えたあとに呼ぶ。配置をやり直して、変更を外へ知らせる。whole は、開閉の全体を指定したか (検索だけが使う)。
    // 検索には外より先に知らせる (外の受け口が文書か開閉を変えても、見る人が閉じた枝を検索が知っているように)。
    // 途中の受け口の中で別の開閉が済んでも、検索には伝える (全体を指定したことは、この操作だけが知っている)
    private commitFold(byUser: boolean, animate: boolean, whole = false): void {
        const { folded, parsed } = this;
        this.update(animate);
        // 文書が替わって、この操作の開閉はなくなった
        if (this.folded !== folded && this.parsed !== parsed) return;
        this.searchListener?.folded(whole);
        if (this.folded === folded) this.hooks.onFoldChange?.(this.getFolded(), byUser);
    }

    // 閉じた枝の中のノードへ移る操作が、移る前に祖先を開く。途中の受け口が図を片付けるか文書を替えたら、番号は別のノードを
    // 指すかもしれないので、残りの知らせをやめて false を返す (呼んだ側は移らない)
    private openAncestors(id: number, animate: boolean): boolean {
        const { parsed } = this;
        const isKept = (): boolean => !this.destroyed && this.parsed === parsed;
        if (!this.unfoldAncestors(id)) return true;
        const { folded } = this;
        this.update(animate);
        if (!isKept()) return false;
        this.searchListener?.folded(false);
        if (!isKept()) return false;
        if (this.folded === folded) this.hooks.onFoldChange?.(this.getFolded(), false);
        return isKept();
    }

    getTransform(): ViewTransform {
        const { x, y, k } = this.panZoom.transform;
        return { x, y, k };
    }

    // 表示位置が置き換わるたびに呼ばれる。byInput は、見る人の入力が続いている間か (アプリの呼び出しだけなら false)
    private transformMoved({ x, y, k }: Readonly<ViewTransform>, byInput: boolean): void {
        const sliding = this.slide !== null && sameTransform(this.slide.now, { x, y, k });
        if (!sliding) this.stopSlide();
        // 操作の終わりを待つ間 (ホイールのあとなど) に図が自分で動いた分も、入力が続いている間のものとして届くので、それは除く
        const byUser = byInput && !sliding && !this.measuring;
        if (k !== this.zoomScale) this.drawnDiff?.raster.follow(k);
        this.drawTransform({ x, y, k });
        if (this.resharing) return;
        // 検索の移動の 1 コマずつでは、終わるのを待っている反応をやめない
        if (!sliding) this.pushing.cancel();
        if (k !== this.zoomScale) {
            this.applyLod(k, byUser);
            // 倍率 0 の間は、増えたものに重ねる色の場所を読めないので、見えるようになったところで置く
            if (this.zoomScale === 0) this.showMotion(this.displayed, this.animation === 0);
            this.zoomScale = k;
            this.searchListener?.rescaled();
        }
        this.positionPopover();
        this.placeOverlays();
        if (!this.measuring) this.hooks.onTransform?.({ x, y, k }, byUser);
    }

    // 表示位置を外の層と図の層に書く。表示位置を変える道筋 (見る人の操作、setTransform、panBy、zoomBy、fit、focusNode など) は、
    // どれも表示位置の知らせからここを通る。画面の画素の大きさは書くたびに読む (ウィンドウを別の画面へ動かしても次に書くときに合う)
    // 差分を出している間は、倍率の一部を図の層の中身に持たせる (中身は CSS がこの変数の値だけ縮める)
    private drawTransform(transform: ViewTransform): void {
        const share = this.drawnDiff?.raster.scale;
        const { pan, canvas } = layerTransforms(transform, window.devicePixelRatio, share);
        this.panLayer.style.transform = pan;
        this.canvas.style.transform = canvas;
        // 動かすだけのときは、図の層に何も書かない (付いていない変数を外しても、書いたことにならない)
        if (share === undefined) this.canvas.style.removeProperty(RASTER);
        else if (this.canvas.style.getPropertyValue(RASTER) !== String(share)) this.canvas.style.setProperty(RASTER, String(share));
        this.drawnDiff?.lineBlur.follow((share ?? 1) * window.devicePixelRatio);
    }

    // 表示位置は変えずに、倍率の分け方だけを 2 つの層に書き直す。書く道筋を 1 つに保つため、これも表示位置の知らせを通し、
    // 表示位置が変わったときの続き (吹き出し、重ねた要素、外への知らせ) は知らせを受けた側で省く
    private reshareScale(): void {
        this.resharing = true;
        try {
            this.panZoom.reapply();
        } finally {
            this.resharing = false;
        }
    }

    // 表示位置を、指定のとおりに置き換える (倍率の上限と下限には丸めない)。数値として使えない指定は無視する
    setTransform({ x, y, k }: ViewTransform): void {
        if (![x, y, k].every(Number.isFinite) || k <= 0) return;
        this.panZoom.moveTo({ x, y, k });
    }

    // 図を、図の要素の中の px の距離で動かす (図の倍率によらない)
    panBy(dx: number, dy: number): void {
        this.panZoom.panBy(dx, dy);
    }

    // 今の倍率に factor を掛ける。point (図の領域の左上からの位置) にある図の場所は、その位置のまま動かない。
    // 使う側のアプリはズームの操作 (右ボタンを押しながらのホイールなど) をこの呼び出しの繰り返しで作るので、
    // 見る人のホイールとピンチと同じくズームの操作として LoD を使う。続いている操作に加わらない呼び出しは、見る人の入力として
    // 知らされないので、ここで決め直す
    zoomBy(factor: number, point: { x: number; y: number }): void {
        const before = this.panZoom.transform.k;
        this.panZoom.zoomBy(factor, point);
        const { k } = this.panZoom.transform;
        if (k !== before) this.applyLod(k, true);
    }

    // 前と同じ表示位置なら、外へ知らせないよう何もしない
    private moveTo(next: ViewTransform | null): void {
        if (next !== null && !sameTransform(next, this.getTransform())) this.setTransform(next);
    }

    // 表示位置を from から to へ動かして見せる。どの点も画面の上をまっすぐ進むよう、位置と倍率を同じ割合で変える
    private slideTo(from: ViewTransform, to: ViewTransform): void {
        const slide = { to, now: from, frame: 0 };
        this.slide = slide;
        this.unnoticed(() => this.moveTo(from));
        const started = performance.now();
        const step = (time: number): void => {
            const t = Math.min(1, Math.max(0, (time - started) / SLIDE_DURATION));
            const passed = easeOut(t);
            slide.now = t === 1 ? to : { x: lerp(from.x, to.x, passed), y: lerp(from.y, to.y, passed), k: lerp(from.k, to.k, passed) };
            this.setTransform(slide.now);
            // 外へ知らせた先が、表示位置を変えたか、次の一致へ移ったか、図を片付けた
            if (this.slide !== slide) return;
            if (t < 1) {
                slide.frame = requestAnimationFrame(step);
                return;
            }
            this.slide = null;
            this.showWaitingPush();
        };
        slide.frame = requestAnimationFrame(step);
    }

    // 動かして見せるのをやめ、今の途中の表示位置に残す
    private stopSlide(): void {
        if (this.slide === null) return;
        cancelAnimationFrame(this.slide.frame);
        this.slide = null;
    }

    // run の間の表示位置の変更を外へ知らせない
    private unnoticed<T>(run: () => T): T {
        const { measuring } = this;
        this.measuring = true;
        try {
            return run();
        } finally {
            this.measuring = measuring;
        }
    }

    // 図の領域の左上からの矩形を、表示位置が動き終えたあとの矩形に直す
    private atRest(rect: Rect): Rect {
        if (this.slide === null) return rect;
        const { x, y, k } = this.getTransform();
        const { to } = this.slide;
        const scale = to.k / k;
        return { x: to.x + (rect.x - x) * scale, y: to.y + (rect.y - y) * scale, width: rect.width * scale, height: rect.height * scale };
    }

    // 配置をやり直しても、hold のノード (見えなくなったか、見えていなかったなら、前にもあとにも見えているいちばん近い祖先) の
    // 画面の位置を変えない。redraw は動き終えた形を描く。続く steps も動き終えた形を測ってよい。
    // そのあとで、animate.nodes ならノードを前の形から、animate.view なら表示位置を見えている所から動かす。
    // 位置の差は、描いている途中の位置からではなく行き先どうしで取る (動きの途中に続けて呼んでも、1 回ずつ待ったときと同じ所に着く)。
    // 途中のフックが文書か開閉 (kept) を変えたら、控えた位置が合わないので残りをやめて false を返す (図を片付けたときも)
    private redrawInPlace(
        hold: number | null,
        redraw: () => void,
        animate: { nodes: boolean; view: boolean },
        steps: ReadonlyArray<() => void> = [],
        kept: () => boolean = () => true,
    ): boolean {
        const { parsed, displayed, targets, slide } = this;
        const isKept = (): boolean => !this.destroyed && this.parsed === parsed && kept();
        const seen = this.getTransform();
        this.stopSlide();
        const done = this.unnoticed(() => {
            this.moveTo(slide?.to ?? null);
            const from = this.getTransform();
            const stay = (): void => {
                for (let id = hold; id !== null; id = this.nodes[id - 1]?.parent ?? null) {
                    const before = targets.get(id);
                    const after = this.targets.get(id);
                    if (!before || !after) continue;
                    this.moveTo({ x: from.x + (before.x - after.x) * from.k, y: from.y + (before.y - after.y) * from.k, k: from.k });
                    return;
                }
            };
            return [redraw, stay, ...steps].every((step) => {
                step();
                return isKept();
            });
        });
        if (this.destroyed) return false;
        const to = this.getTransform();
        // 途中だった移動は、図をその場で描き直すだけの変更 (外からの差し替えなど) が割り込んでも、続きを動かして見せる
        const slides = done && (animate.view || (slide !== null && this.options.animate));
        // 配置の変わる動きでは、表示位置の差もノードの動きに含めて、1 つの動きに見せる。倍率も変わるなら含められないので、その場で切り替える
        const joined = !animate.view && to.k === seen.k;
        if (done && animate.nodes && (joined || slides)) {
            const [dx, dy] = joined ? [(seen.x - to.x) / to.k, (seen.y - to.y) / to.k] : [0, 0];
            this.displayed = new Map([...displayed].map(([id, rect]) => [id, { ...rect, x: rect.x + dx, y: rect.y + dy }]));
            this.animateToTargets(true);
        }
        if (sameTransform(seen, to)) return done;
        if (slides && !(animate.nodes && joined)) this.slideTo(seen, to);
        else this.hooks.onTransform?.(to, false);
        return done && isKept();
    }

    // 検索が一致へ移るときの、開閉、吹き出し、表示位置の変更を 1 回で行う。途中の形は画面に出ない。
    // 最後まで当てたら true。途中のフックが文書か開閉を変えてやめたら false (呼んだ側が、変わった図に当て直す)
    private travel({ folded, popover, hold, zoom: enlarge, fitPopover, place, animate, quiet }: Travel): boolean {
        if (this.nodes.length === 0) return true;
        const { parsed } = this;
        const next = this.branchesIn(folded);
        const refolds = !sameSet(next, this.folded);
        // 吹き出しを閉じるだけなら測るものがない。続いている動きに触れずに終える
        if (!refolds && typeof popover !== 'number' && !enlarge && !fitPopover && !place) {
            if (popover === null) this.hidePopover();
            return this.parsed === parsed && sameSet(next, this.folded);
        }
        const moving = this.animation !== 0;
        const redraw = (): void => {
            if (refolds) {
                this.folded = next;
                this.update(false);
            } else if (moving) this.animateToTargets(false);
        };
        const shown = this.popoverNode?.id ?? null;
        const steps = [
            // 開くのを断られても、前の一致の吹き出しを残さない
            () => {
                if (popover !== 'keep' && popover !== shown) this.hidePopover();
            },
            () => {
                const node = popover === 'keep' || popover === null ? undefined : this.nodes[popover - 1];
                if (!node || !this.isShown(node.id) || !this.opensPopover(node)) return;
                if (this.popoverNode !== node || !this.popoverPinned) this.showPopover(node, true, false);
            },
            () => this.moveTo(enlarge?.() ?? null),
            () => {
                if (!fitPopover || this.popover.hidden) return;
                fitPopover(this.popover);
                this.positionPopover();
            },
            () => this.moveTo(place?.() ?? null),
        ];
        const animates = animate && this.options.animate;
        const motion = { nodes: animates && (refolds || moving) && this.options.layoutOverride === null, view: animates && !refolds };
        if (!this.redrawInPlace(hold, redraw, motion, steps, () => sameSet(next, this.folded))) return false;
        if (refolds && !quiet && this.folded === next) this.hooks.onFoldChange?.(this.getFolded(), false);
        return true;
    }

    // 倍率が変わったときに LoD を使うかを決め直す。zooming はズームの操作 (見る人のホイールとピンチ、zoomBy) による変化か。
    // 操作でない変化 (setTransform、fit、focusNode など 1 回で移るもの) では使い始めない (移った先の文字の前に代わりの絵を挟まない)。
    // 操作の間は、止まったら文字に戻すタイマーを掛け直す。GUI 編集でも閲覧と同じに使う (名前と詳細の入力欄は重ね置きの層にあり、箱の中身ではないので隠れない)
    private applyLod(k: number, zooming: boolean): void {
        // 倍率の知らせを受けたアプリのコードが、図を片付けていることがある
        if (this.destroyed) return;
        const shown = (zooming || this.lodShown) && usesLod(k, window.devicePixelRatio, this.lodShown);
        // タイマーは目印より先に掛ける。目印が付くのを見張るアプリのコードが、その場で図を片付けたら、このタイマーも止まるように
        if (shown && zooming) {
            window.clearTimeout(this.lodTimer);
            this.lodTimer = window.setTimeout(() => this.toggleLod(false), LOD_SETTLE);
        }
        this.toggleLod(shown);
    }

    // 図の要素に data-lod を付け外しする (箱の中身を代わりの絵にする見た目の規則が読む)。外すときはタイマーも止める
    private toggleLod(shown: boolean): void {
        if (!shown) window.clearTimeout(this.lodTimer);
        if (shown === this.lodShown) return;
        this.lodShown = shown;
        this.host.setAttribute('data-lod', shown ? '' : null);
        this.askRepaint();
    }

    // 図の中の検索が使う内側の口。作るだけなら DOM に触れない
    private createSearchPort(): SearchPort {
        return {
            root: this.root,
            area: () => this.viewport.getBoundingClientRect(),
            space: () => this.clientSpace(),
            ownsKeys: () => this.ownsKeys() && this.isOnPage(),
            settle: () => this.settle(),
            listen: (listener) => (this.searchListener = listener),
            places: (id) => this.shownPlacesOf(id),
            elementOf: (id) => (this.isShown(id) ? (this.elements.get(id) ?? null) : null),
            popover: () => (this.popoverNode && !this.popover.hidden ? { id: this.popoverNode.id, pinned: this.popoverPinned, byUser: this.popoverByUser, element: this.popover } : null),
            settledRect: (id) => {
                const rect = this.nodeRects([id], { settled: true }).get(id);
                return rect ? this.atRest(rect) : null;
            },
            frameOf: (group, member) => this.settledFrameOf(group, member),
            foldGap: (id) => this.foldGapOf(id),
            placeOverlays: () => this.placeOverlays(),
            setMarks: (marks) => this.setSearchMarks(marks),
            travel: (change) => this.travel(change),
            announceFolds: () => this.hooks.onFoldChange?.(this.getFolded(), true),
            dropOverlayLayer: () => this.dropOverlayLayer(),
        };
    }

    // 検索に、文字の色を付け直すよう知らせる
    private askRepaint(): void {
        if (!this.replacing) this.searchListener?.repaint();
    }

    private shownPlacesOf(id: number): ShownPlaces {
        const node = this.nodes[id - 1];
        if (!node) return { details: 'none', tags: 'none' };
        const details = this.detailsModeOf(node);
        return {
            details: details === 'never' ? 'none' : details === 'always' ? 'node' : 'popover',
            tags: this.tagModeOf(node) === 'never' ? 'none' : this.tagsInPopover(node) ? 'popover' : 'node',
        };
    }

    // member を含む枠とラベルの、動き終えたあとの矩形。ラベルは枠の左上の角に付いているので、枠の角の動く分だけずらす
    private settledFrameOf(group: string, member: number): { outline: Rect; label: Rect; element: SVGElement; index: number } | null {
        const drawn = this.drawnFrames.find((item) => item.id === group && item.frame.members.includes(member));
        if (!drawn) return null;
        const space = this.clientSpace();
        const outline = rectWithin(drawn.outline, space);
        const label = boundsOf(drawn.label.map((part) => rectWithin(part, space)));
        const shown = this.outlineOf(drawn.frame, this.displayed);
        const goal = this.outlineOf(drawn.frame, this.targets);
        if (shown && goal) {
            const { k } = this.panZoom.transform;
            const [dx, dy] = [(goal.x - shown.x) * k, (goal.y - shown.y) * k];
            outline.x += dx;
            outline.y += dy;
            outline.width += (goal.width - shown.width) * k;
            outline.height += (goal.height - shown.height) * k;
            label.x += dx;
            label.y += dy;
        }
        return { outline: this.atRest(outline), label: this.atRest(label), element: drawn.outline, index: this.frameIndexOf(drawn.outline) };
    }

    // ノードの箱の辺 (左から右の範囲は右、上から下の範囲は下) から、開閉の丸の外の端に間を足した所までの幅
    private foldGapOf(id: number): number {
        const center = this.foldOffset(id);
        const box = this.nodeRects([id]).get(id);
        if (!center || !box) return 0;
        const { k } = this.panZoom.transform;
        const out = this.nodeDirection(id) === 'TB' ? center.y - box.height : center.x - box.width;
        return out + FOLD_EXTENT * k + SEARCH_LABEL_GAP;
    }

    private setSearchMarks(marks: SearchMarks | null): void {
        if (sameMarks(this.searchMarks, marks)) return;
        this.searchMarks = marks;
        for (const [id, element] of this.elements) this.applySearchMarks(id, element);
        this.applyHighlight();
        // 薄さを消した線に残る空の style を外し、検索の前と同じ要素に戻す
        if (marks === null) for (const line of this.edgeLayer.querySelectorAll('[style=""]')) line.removeAttribute('style');
        this.drawFrames(this.displayed);
        this.placeOverlays();
    }

    private applySearchMarks(id: number, element: HTMLElement): void {
        element.toggleAttribute('data-search-hit', this.searchMarks?.nodes.has(id) ?? false);
        element.toggleAttribute('data-search-current', this.searchMarks?.current === id);
        element.toggleAttribute('data-search-details', this.searchMarks?.details.has(id) ?? false);
    }

    private dropOverlayLayer(): void {
        if (!this.overlayLayer || this.overlays.length > 0) return;
        this.overlayObserver.unobserve(this.overlayLayer);
        this.overlayLayer.remove();
        this.overlayLayer = null;
    }

    // 図の内容が占める範囲 (図の座標)。全体表示が収める範囲と同じで、枠の張り出しとラベルの行を含む。
    // 動きの補間の途中でも、動き終えたあとの配置で答える。描くものがなければ null
    contentBounds(): Rect | null {
        if (this.targets.size === 0) return null;
        // 枠はノードの外へ余白のぶん広がり、その上にラベルの行が付くので、図の範囲に含める
        const framed = this.frames.flatMap((frame) => {
            const outline = this.outlineOf(frame, this.targets);
            return outline ? [{ ...outline, y: outline.y - LABEL_HEIGHT, height: outline.height + LABEL_HEIGHT }] : [];
        });
        // 線は、ノードと枠の外を回ることがある
        const lines = roomOf(this.routes, LINE_ROOM);
        return boundsOf([...[...this.targets].map(([id, rect]) => this.withGap(id, rect)), ...framed, ...this.shiftedLabelRects(), ...(lines ? [lines] : [])]);
    }

    // 入ってくる線を避けてずらした枠のラベルの矩形 (動き終えたあとの配置で。ずらしのない図では空)
    private shiftedLabelRects(): Rect[] {
        return this.frames.flatMap((frame) => {
            const shift = this.labelShiftOf(frame);
            const outline = shift && this.outlineOf(frame, this.targets);
            return outline ? [this.labelRectOf(frame, outline)] : [];
        });
    }

    // 枠のラベルの矩形。outline は枠の矩形
    private labelRectOf(frame: Frame, outline: Rect): Rect {
        const group = this.model?.groups.findIndex(({ id }) => id === frame.group.id) ?? -1;
        return { x: outline.x + (this.labelShiftOf(frame)?.dx ?? FRAME_LABEL_INSET), y: outline.y - LABEL_HEIGHT, width: this.labels.get(group) ?? 0, height: LABEL_HEIGHT };
    }

    // 図の内容の範囲を、図の領域から inset を除いた所の中央に収める (動きなしで替える)。少し余白を残し、
    // 小さい図は 2 倍までしか拡大しない。inset を除くと何も残らないときは、図の領域の全体に収める
    fit(inset: FitInset = {}): void {
        if (!this.settle()) return;
        const bounds = this.contentBounds();
        if (!bounds) return;
        const { clientWidth, clientHeight } = this.viewport;
        const left = finiteOrZero(inset.left);
        const top = finiteOrZero(inset.top);
        let area: Rect = { x: left, y: top, width: clientWidth - left - finiteOrZero(inset.right), height: clientHeight - top - finiteOrZero(inset.bottom) };
        if (area.width <= 0 || area.height <= 0) area = { x: 0, y: 0, width: clientWidth, height: clientHeight };
        const k = Math.min(2, (area.width * 0.94) / Math.max(bounds.width, 1), (area.height * 0.92) / Math.max(bounds.height, 1));
        const x = area.x + (area.width - bounds.width * k) / 2 - bounds.x * k;
        const y = area.y + (area.height - bounds.height * k) / 2 - bounds.y * k;
        this.panZoom.moveTo({ x, y, k });
    }

    // 指定のノードの箱の左上を、図の領域の決まった位置に置いて、倍率を合わせる。
    // 拡大した状態でも、目的のノードを画面に入れて確かめられるようにするためのもの。閉じた枝の中にあれば、先に開く
    focusNode(id: number, k: number): void {
        const { parsed } = this;
        // 文書が替わったら、番号は別のノードを指すかもしれない
        if (!this.settle() || this.parsed !== parsed) return;
        // 表示位置をすぐに切り替えるので、開くときの動きは付けない
        if (!this.hasNode(id) || !this.openAncestors(id, false)) return;
        const rect = this.targets.get(id);
        if (!rect) return;
        // 型のない呼び出しから文字列の数が来ても、表示位置は数で持つ
        const scale = Number(k);
        this.panZoom.moveTo({ x: FOCUS_POINT.x - (rect.x + paddingX) * scale, y: FOCUS_POINT.y - rect.y * scale, k: scale });
    }

    // 選んだノードに data-selected を付け、ほかのノードから外す。文書にない id は捨てる。
    // 閉じた枝の中でまだ要素のないノードは、要素を作るときに付ける。文書を差し替えると選択は空に戻る
    setSelection(ids: Iterable<number>): void {
        this.selection = new Set([...ids].filter((id) => this.hasNode(id)));
        for (const [id, element] of this.elements) element.toggleAttribute('data-selected', this.selection.has(id));
        // 検索の間、選んだノードは薄くしない。差分を出している間は、下線と丸もぼかさない
        if (this.searchDims || this.drawnDiff !== null) this.applyNodeHighlight();
    }

    // 付け替え先のノードに data-drop-target を付ける (付くのは 1 つだけ。null で外す)。
    // 見えていないノード (閉じた枝の中) には付けず、あとで開いても付けない
    setDropTarget(id: number | null): void {
        if (this.dropTarget !== null) this.elements.get(this.dropTarget)?.removeAttribute('data-drop-target');
        const element = id !== null && this.isShown(id) ? this.elements.get(id) : undefined;
        this.dropTarget = element && id !== null ? id : null;
        element?.toggleAttribute('data-drop-target', true);
    }

    // 画面の矩形とマウスの位置を、図の領域 (element を渡せばその要素) の左上からの、図の要素の中の px に直す。呼んだときの位置で測るので、使うたびに呼ぶ。
    // 重ね置きと吹き出しを置き直す間だけは、覚えた親の倍率を使う。パンとズームのこまごとに置き直すので、そのたびに測ると、Safari が図の全体の配置を調べ直し、
    // ノードの多い図のパンが遅くなる。倍率が変われば図の領域の画面の大きさも変わる。大きさと倍率が打ち消し合って変わらないときは、大きさの監視と、操作の始め (settle) が忘れさせる
    /** @internal */
    clientSpace(element: HTMLElement = this.viewport): ClientSpace {
        const { width, height } = this.viewport.getBoundingClientRect();
        if (!this.placing || this.knownScale?.width !== width || this.knownScale.height !== height) this.knownScale = { width, height, scale: parentScaleOf(this.viewport) };
        return spaceFrom(element.getBoundingClientRect(), this.knownScale.scale);
    }

    private whilePlacing<T>(place: () => T): T {
        const outer = this.placing;
        this.placing = true;
        try {
            return place();
        } finally {
            this.placing = outer;
        }
    }

    // 見えているノードの箱の矩形。図の領域の左上からの、図の要素の中の px (zoomBy の point と同じ。親の transform や zoom を掛ける前) で、動きの途中は今描いている位置。
    // settled なら、動き終えたあとの位置 (配置の目標) を今の表示の変換で返す。ids を省くと見えている全部。
    // 閉じた枝の中のノードと文書にない id は入れない (図の領域の外へパンしたノードは入れる)
    nodeRects(ids?: Iterable<number>, options: NodeRectsOptions = {}): Map<number, Rect> {
        return this.pushing.aside(() => this.readNodeRects(ids, options));
    }

    private readNodeRects(ids: Iterable<number> | undefined, options: NodeRectsOptions): Map<number, Rect> {
        const visible = this.visibleIds();
        const space = clientSpaceOf(this.viewport);
        const { k } = this.panZoom.transform;
        const rects = new Map<number, Rect>();
        for (const id of ids ?? visible) {
            const box = visible.has(id) ? this.boxes.get(id) : undefined;
            if (!box) continue;
            const rect = rectWithin(box, space);
            // ノードの要素は配置の矩形の位置へ平行移動するだけなので、今の位置と目標の差に図の倍率を掛けて足す
            const shown = options.settled ? this.displayed.get(id) : undefined;
            const goal = this.targets.get(id);
            if (shown && goal) {
                rect.x += (goal.x - shown.x) * k;
                rect.y += (goal.y - shown.y) * k;
            }
            rects.set(id, rect);
        }
        return rects;
    }

    // ノードの開閉の丸の中心の、nodeRects の箱の左上からの距離 (図の要素の中の px)。開閉の丸を持たないノードと、見えていないノードは null。
    // 箱の上に重ねる点とつまみが丸を避けるのに使う
    /** @internal */
    foldOffset(id: number): { x: number; y: number } | null {
        if (!this.hasFold(id) || !this.visibleIds().has(id)) return null;
        const rect = this.displayed.get(id) ?? this.targets.get(id);
        if (!rect) return null;
        const { k } = this.panZoom.transform;
        const [cx, cy] = this.foldCenterOf(id, rect);
        // ノードの箱は配置の矩形から横へ paddingX ずらして置く
        return { x: (cx - rect.x - paddingX) * k, y: (cy - rect.y) * k };
    }

    // 図の領域の中でノードが動いたかもしれないときに呼ぶ聞き手を付ける (1 つだけ。null で外す)。重ねた要素を置き直すのと同じ時
    // (パン、ズーム、枝の開閉の毎コマ、図の領域の大きさの変化、文書の差し替え) に、重ねた要素がなくても、置き直したあとに呼ぶ。
    // 文書を差し替えている途中にも呼ぶので、聞き手は documentCount で見分ける
    /** @internal */
    setMoveListener(listener: (() => void) | null): void {
        this.moveListener = listener;
    }

    // 受け取った文書の数。同じ文書を渡し直されても増えるので、番号で指したノードと線がまだ同じ図のものかを見分けられる
    /** @internal */
    get documentCount(): number {
        return this.documents;
    }

    // 線を引くドラッグの途中に出す線。sources のそれぞれから、重ねている相手のノードか、マウスカーソルの位置まで。
    // 座標は nodeRects と同じ。相手のノードが見えていなければ null
    /** @internal */
    linkDraft(sources: readonly number[], end: DraftEnd): LinkDraft | null {
        // 最上位のノードは、矢印が入るとルートからの線が消える
        const keepsTreeLine = (id: number): boolean => (this.nodes[id - 1]?.depth ?? 0) > 2;
        return draftOf(sources, end, {
            transform: this.getTransform(),
            rects: this.displayed,
            padding: paddingX,
            direction: this.model?.direction ?? 'LR',
            groups: this.model?.groups ?? [],
            groupsOf: this.model?.groupsOf ?? new Map(),
            directionOf: (id) => this.directionOf(id),
            parentOf: (id) => this.layoutParents.get(id),
            edges: this.edges,
            entryOf: (id, rect, direction) => this.arrowEntryOf(id, rect, direction, keepsTreeLine(id)),
            titleOf: (id, rect) => this.titleMiddleOf(id, rect),
        });
    }

    // 矢印の先が入る点。左から右は題の高さ、上から下は上の辺の中央の少し上。
    // 詳細を開いたノードはツリーの線も題の高さに入るので、両方が入るなら矢印を少し上げる
    private arrowEntryOf(id: number, rect: Rect, direction: Direction, meetsTreeLine: boolean): Point {
        if (direction === 'TB') return [centerX(rect), rect.y - ARROW_GAP];
        return [rect.x, this.titleMiddleOf(id, rect) - (meetsTreeLine && this.joinsAtTitle(id) ? OPEN_ARROW_LIFT : 0)];
    }

    // ノードのいる範囲の向き (直近の配置の結果)。向きつきの経路に入らない図と、配置にないノード (閉じた枝の中、文書にない id) は 'LR'
    /** @internal */
    nodeDirection(id: number): Direction {
        return this.hasNode(id) ? this.directionOf(id) : 'LR';
    }

    // 残像の番号でも引く
    private directionOf(id: number): Direction {
        return this.nodeDirections.get(id) ?? 'LR';
    }

    // 直近の配置の、親を含まない枠 (兄弟だけを囲み、外と違う向きで並ぶ範囲) の根たちと枠の中の向き。
    // 根が 2 つ以上あるかは残像も入れて数え、残像は根に入れない
    /** @internal */
    siblingFrames(): Array<{ roots: number[]; direction: Direction }> {
        return this.frameEntries.flatMap(({ roots, direction, outerDirection }) => {
            const own = roots.filter((id) => id > 0);
            return roots.length > 1 && direction !== outerDirection && own.length > 0 ? [{ roots: own, direction }] : [];
        });
    }

    // 直近の配置の、向きを書いた枠 (見えない枠も含む) の根たちと枠の中の向き。内側の枠が先。
    // 上の siblingFrames と違い、木の親が枠の外にあるノードを根とする。relations の線でつないだ続きの見出しは、配置の上では前の見出しの子になり、
    // 配置の根から外れるが、線は枠の中を枠の向きに通る
    /** @internal */
    directedFrames(): Array<{ roots: number[]; direction: Direction }> {
        const { model } = this;
        if (!model) return [];
        // 道筋の計算は外側の枠を先に返す
        return [...this.frameEntries].reverse().map(({ group, roots, direction }) => {
            const name = model.groups[group]?.id;
            const isMember = (id: number | null | undefined): boolean => id != null && name !== undefined && (model.groupsOf.get(id) ?? []).includes(name);
            // 同じグループの枠が離れて 2 つ以上あることがある。配置の親をメンバーだけでたどり、この枠の根に着くものを、この枠のメンバーとする
            const topOf = (id: number): number => {
                const above = this.layoutParents.get(id);
                return above === undefined || roots.includes(id) || !isMember(above) ? id : topOf(above);
            };
            const own = this.nodes.filter(({ id, parent }) => this.targets.has(id) && isMember(id) && !isMember(parent) && roots.includes(topOf(id)));
            return { roots: own.map(({ id }) => id), direction };
        });
    }

    // 直近の配置の、見えているノードの箱と、描いている線の両端のノード。座標は図の中の px で、動きの途中でも動き終えた位置
    // (画面から測る nodeRects は、縮小した図で丸めの分だけずれる)。閉じた枝の中への線の端は、見えている代表のノード。残像は入れない
    /** @internal */
    settledLayout(): { boxes: Map<number, Rect>; lines: Array<{ source: number; target: number }> } {
        const boxes = new Map<number, Rect>();
        for (const [id, rect] of this.targets) {
            if (id < 0) continue;
            const box = boxWithin(rect);
            // 名前が空の項目は配置の幅も 0 なので、狭めると負になる
            boxes.set(id, { ...box, width: Math.max(0, box.width) });
        }
        const lines = this.edges.flatMap(({ edge: { source, target }, points }) => (points ? [{ source, target }] : []));
        return { boxes, lines };
    }

    // 行き先のない向きの矢印キーに、選んだノードを押した向きへ少し動かして戻すことで答える (動きを減らす設定なら、選択の枠の押した側の辺を
    // 光らせる)。選択、配置、表示位置は変えない。
    // overlays は、重ね置きの層にある、ノードと一緒に動く部品。配置の動きか、検索で表示位置が移っている途中なら、終わってから出す
    // (その前に図が変わったら出さない)
    /** @internal */
    pushBack(id: number, toward: PushToward, overlays: readonly HTMLElement[]): void {
        if (!this.destroyed) this.pushing.start({ id, toward, overlays }, this.isFigureMoving());
    }

    private isFigureMoving(): boolean {
        return this.animation !== 0 || this.slide !== null;
    }

    private showWaitingPush(): void {
        if (!this.isFigureMoving()) this.pushing.settled();
    }

    // 上の反応の途中か、出すのを待っている途中なら、やめて反応の前の見た目に戻す
    /** @internal */
    cancelPushBack(): void {
        this.pushing.cancel();
    }

    // 反応の途中で (clientX、clientY) を押したら、反応をやめて、その押下とクリックを受けるものを返す。反応と関わらない押下なら null。
    // 狙いは動く前の絵で付けているので、元の位置にノードか部品があれば、それが受ける。なければ、ずれて見えていた pressed が受ける
    // (重ね置きの層の部品と開閉の丸は部品そのもの、ノードの中のチェック、詳細の印、タグなどは押した要素)
    /** @internal */
    pressDuringPushBack(pressed: Element, x: number, y: number): Element | null {
        const moving = this.pushing.movingParts();
        this.pushing.cancel();
        if (moving.length === 0) return null;
        const movingPartOf = (element: Element): Element | undefined => moving.find((part) => part.contains(element));
        const seen = movingPartOf(pressed);
        const resting = elementAt(this.root, x, y);
        const part = resting && (movingPartOf(resting) ?? resting.closest('.mdag-node, .mdag-fold'));
        if (part && !part.contains(pressed)) return resting;
        return seen?.matches('.mdag-node') ? pressed : (seen ?? null);
    }

    private showPush({ id, toward, overlays }: Push): Reaction | null {
        const element = this.elements.get(id);
        const box = this.readNodeRects([id], {}).get(id);
        if (!element || !box) return null;
        const { k } = this.panZoom.transform;
        // 設定は途中で変えられるので、出すたびに読む
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return lightEdge(element, { width: box.width / k, height: box.height / k }, toward);
        const underlines = (this.underlines ?? []).flatMap((underline) => (underline.id === id ? [underline.element] : []));
        const circles = this.controlLayer.querySelectorAll(`circle[data-id="${id}"]`);
        // 差分を出している間、ノードと丸は倍率の一部を自分で持ち、その分は自分を動かす距離に掛からない。途中で分け方が変わると位置が飛ぶので、先に合わせる
        const raster = this.drawnDiff?.raster;
        raster?.settle();
        const parts = (elements: Iterable<Element>, scale: number): Array<{ part: Element; scale: number }> => [...elements].map((part) => ({ part, scale }));
        return pushParts([...parts([element, ...circles], k / (raster?.scale ?? 1)), ...parts(underlines, k), ...parts(overlays, 1)], toward);
    }

    // 直近の配置の、join の集約のキー (集約の 1 本の選択が描き直したあとも図にあるかを確かめる)
    /** @internal */
    aggregateKeys(): string[] {
        return this.aggregates.map((aggregate) => aggregate.key);
    }

    // ノードを図の領域に入れる。閉じた枝の中なら祖先を開き (onFoldChange は byUser false)、動き終えたあとの位置が
    // 図の領域の辺から margin (図の要素の中の px) を残して収まるよう、いちばん短い距離だけパンする。倍率は変えない。収まっていれば動かさない
    ensureVisible(id: number, margin = VISIBLE_MARGIN): void {
        const { parsed } = this;
        // 文書が替わったら、番号は別のノードを指すかもしれない
        if (!this.settle() || this.parsed !== parsed) return;
        if (!this.hasNode(id) || !this.openAncestors(id, this.options.animate)) return;
        const settled = this.nodeRects([id], { settled: true }).get(id);
        if (!settled) return;
        const rect = this.atRest(settled);
        const keep = Number.isFinite(margin) ? margin : VISIBLE_MARGIN;
        const { width, height } = clientSpaceOf(this.viewport);
        const dx = shiftInto(rect.x, rect.width, width, keep);
        const dy = shiftInto(rect.y, rect.height, height, keep);
        if (dx === 0 && dy === 0) return;
        // 検索の移動の途中なら、測ったのと同じ、移り終えた所から動かす
        this.moveTo(this.slide?.to ?? null);
        this.panBy(dx, dy);
    }

    // 要素を重ね置きの層に入れ、描画の毎コマ、パンとズーム、図の領域と要素の大きさの変化のたびに anchor の位置へ置く。
    // 相手が見えないか、なくなったら element.hidden を true にし、戻ったら外す。戻り値の関数で外す (何度呼んでもよい)。
    // 外すと、view が書いた style (位置、label と cover の幅と高さ) を元に戻す。同じ要素をもう一度渡すと、前の置き方を外して置き直す
    attachOverlay(element: HTMLElement, anchor: OverlayAnchor): () => void {
        // 片付いた図は要素に触らない (ほかの図に重ねてある要素のことがある)
        if (this.destroyed) return () => undefined;
        const existing = this.overlays.find((entry) => entry.element === element);
        if (existing) this.detachOverlay(existing);
        const entry: OverlayEntry = {
            element,
            anchor,
            hiddenByView: false,
            sized: false,
            saved: { width: element.style.width, height: element.style.height, transform: element.style.transform },
        };
        this.overlays = [...this.overlays, entry];
        this.ensureOverlayLayer().append(element);
        this.overlayObserver.observe(element);
        this.knownScale = null;
        this.placeOverlays([entry]);
        return () => this.detachOverlay(entry);
    }

    // 重ね置きの層。図の要素の直下、図の領域のすぐ上に置く。押下は中の要素だけが受ける (見た目はスタイルシート)
    private ensureOverlayLayer(): HTMLDivElement {
        if (this.overlayLayer) return this.overlayLayer;
        const layer = document.createElement('div');
        layer.className = 'mdag-overlays';
        // 図の領域と同じく、中の入力欄へフォーカスが移ってもスクロールされたままにしない
        layer.addEventListener('scroll', () => layer.scrollTo(0, 0));
        this.viewport.after(layer);
        this.overlayObserver.observe(layer);
        this.overlayLayer = layer;
        return layer;
    }

    private detachOverlay(entry: OverlayEntry): void {
        if (!this.overlays.includes(entry)) return;
        this.overlays = this.overlays.filter((item) => item !== entry);
        const { element, saved } = entry;
        this.overlayObserver.unobserve(element);
        if (element.parentElement === this.overlayLayer) element.remove();
        element.style.width = saved.width;
        element.style.height = saved.height;
        element.style.transform = saved.transform;
        if (entry.hiddenByView) element.hidden = false;
    }

    // 重ねた要素を今の相手の位置へ置く。相手の矩形は描いてある要素から読むので、描画とパンとズームのあとに呼ぶ
    private placeOverlays(entries?: readonly OverlayEntry[]): void {
        this.pushing.aside(() => this.placeEntries(entries ?? this.overlays));
        if (!entries) this.moveListener?.();
    }

    private placeEntries(entries: readonly OverlayEntry[]): void {
        if (entries.length === 0) return;
        const isOver = this.watchDocument();
        this.whilePlacing(() => {
            const context: OverlayContext = { space: this.clientSpace(), visible: this.visibleIds(), k: this.panZoom.transform.k };
            for (const entry of entries) if (!isOver()) this.placeOverlay(entry, context);
        });
        // 重ねた要素か、置き場の範囲を答える関数が文書を替えたら、途中まで前の文書で決めた位置なので、替わった図に合わせて置き直す
        if (isOver() && !this.destroyed) this.placeEntries(this.overlays);
    }

    private placeOverlay(entry: OverlayEntry, context: OverlayContext): void {
        const { element, anchor } = entry;
        const subject = this.overlaySubjectOf(anchor.target, context);
        if (!subject) {
            if (!element.hidden) {
                element.hidden = true;
                entry.hiddenByView = true;
            }
            return;
        }
        if (entry.hiddenByView) {
            element.hidden = false;
            entry.hiddenByView = false;
        }
        const places = (Array.isArray(anchor.place) ? anchor.place : [anchor.place]).map((place) => (place === 'label' && subject.label === null ? subject.labelAs : place));
        // 要素の大きさで置く候補があれば、view が入れた幅と高さを外してから測る
        if (entry.sized && places.some((place) => place !== 'label' && place !== 'cover')) {
            element.style.width = entry.saved.width;
            element.style.height = entry.saved.height;
            entry.sized = false;
        }
        const own = { width: element.offsetWidth, height: element.offsetHeight };
        const span = anchor.within?.() ?? null;
        const spots = places.map((place) => {
            const spot = overlaySpot(place, subject, own, anchor.gap ?? OVERLAY_GAP);
            if (span === null || (spot.place !== 'top' && spot.place !== 'bottom')) return { ...spot, shifted: false };
            return { ...spot, x: placeInSpan(spot.x, spot.width, span), shifted: true };
        });
        const { width, height } = context.space;
        // 左右にずらした置き場は、左右をもう範囲に収めてある (範囲より広いものは右にそろえてある) ので、上下だけで選ぶ
        const fits = (item: (typeof spots)[number]): boolean =>
            item.y >= 0 && item.y + item.height <= height && (item.shifted || (item.x >= 0 && item.x + item.width <= width));
        const avoid = anchor.avoid?.() ?? null;
        const fitting = spots.filter(fits);
        const clear = avoid === null ? undefined : spots.flatMap((item) => besideRect(item, avoid, span?.left ?? 0) ?? []).find(fits);
        const spot = clear ?? (avoid === null ? fitting[0] : fitting.at(-1)) ?? spots[0];
        if (!spot) return;
        const at = `translate(${spot.x}px, ${spot.y}px)`;
        if (spot.place === 'label' || spot.place === 'cover') {
            // label は図の座標の大きさを入れて図の倍率で拡大し、cover は図の倍率を掛けたあとの大きさをそのまま入れる
            const scale = spot.place === 'label' ? context.k : 1;
            element.style.width = `${spot.width / scale}px`;
            element.style.height = `${spot.height / scale}px`;
            element.style.transform = spot.place === 'label' ? `${at} scale(${scale})` : at;
            entry.sized = true;
        } else {
            element.style.transform = at;
        }
    }

    // 重ねる相手の矩形。相手が見えない (閉じた枝の中、文書にない、知らない id) ときは null。
    // nodes は見えているものだけを囲む。group は frame 番目の枠 (なければ描いた順で最初の枠。label は枠のラベルの文字とロゴ)、枠がなければ見えているメンバーの箱を囲む
    private overlaySubjectOf(target: OverlayTarget, context: OverlayContext): OverlaySubject | null {
        const { space, visible } = context;
        const boxRect = (id: number): Rect | null => {
            const box = visible.has(id) ? this.boxes.get(id) : undefined;
            return box ? rectWithin(box, space) : null;
        };
        if ('node' in target) {
            const rect = boxRect(target.node);
            if (!rect) return null;
            return { rect, label: this.namePlaceIn(target.node, context) ?? rect, labelAs: 'cover' };
        }
        if ('nodes' in target) {
            const rects = target.nodes.flatMap((id) => boxRect(id) ?? []);
            return rects.length > 0 ? { rect: boundsOf(rects), label: null, labelAs: 'cover' } : null;
        }
        const model = this.model;
        if (!model?.groups.some((group) => group.id === target.group)) return null;
        const frames = this.drawnFrames.filter((item) => item.id === target.group);
        const frame = frames[target.frame ?? 0] ?? frames[0];
        if (frame) return { rect: rectWithin(frame.outline, space), label: boundsOf(frame.label.map((part) => rectWithin(part, space))), labelAs: 'top' };
        const members = [...model.groupsOf].flatMap(([id, groups]) => (groups.includes(target.group) ? (boxRect(id) ?? []) : []));
        return members.length > 0 ? { rect: boundsOf(members), label: null, labelAs: 'top' } : null;
    }

    // ノードの名前の入力欄を重ねる矩形
    private namePlaceIn(id: number, { space, k }: OverlayContext): Rect | null {
        const box = this.boxes.get(id);
        const found = box && namePlaceOf(box);
        if (!found) return null;
        const rect = rectWithin(found.place, space);
        return found.emptyRow ? { ...rect, height: (rowHeightOf(this.nodeLayer) ?? 2 * TITLE_MIDDLE) * k } : rect;
    }

    private hasNode(id: number): boolean {
        return Number.isInteger(id) && this.nodes[id - 1]?.id === id;
    }

    // 閉じた枝の中でないか (祖先がどれも閉じていない)
    /** @internal */
    isShown(id: number): boolean {
        if (!this.hasNode(id)) return false;
        for (let parent = this.nodes[id - 1]?.parent ?? null; parent !== null; parent = this.nodes[parent - 1]?.parent ?? null) {
            if (this.folded.has(parent)) return false;
        }
        return true;
    }

    // 線の道筋と枠の入口を受け取る。配置を外の関数が決めた図 (null) には道筋がない
    // edges は、道筋の計算の線の番号が指す並び。gone は、道筋を求めるために渡した消した線で、同じ両端を結ぶ関係の線が図にあれば描かない
    private takeRoutes(routing: Routing, edges: ReadonlyArray<PlacedEdge | undefined>, gone: readonly ExtraLine[] = []): void {
        this.badgePlaces = null;
        const linked = new Set(this.edges.filter((placed) => !isTreeLine(placed)).map(({ edge }) => `${edge.source}>${edge.target}`));
        const extraLines = gone.map((line) => (linked.has(`${line.source}>${line.target}`) ? undefined : line));
        this.goneLines = extraLines.flatMap((line) => line ?? []);
        this.frameEntries = routing.frameEntries;
        this.settledOutlines = null;
        this.settledRoutes = null;
        this.exits = null;
        this.underlines = null;
        this.routes = withBends(drawnRoutesOf(routing, { edges, aggregates: this.aggregates, ghostEdges: this.ghostEdges, extraLines }));
        this.edges = this.withDrawnPoints(this.edges);
    }

    // 描いた道筋の点を入れた線。どの知らせでも同じ値を渡す。
    // points は角を丸める前の点で、集約に入る線では集約点を通って行き先まで。source と target はその両端
    private withDrawnPoints(edges: readonly PlacedEdge[]): PlacedEdge[] {
        const { lines, joins } = this.routes;
        return edges.map((placed) => {
            const route = lines.get(this.edgeKey(placed));
            const aggregate = this.aggregateOfEdge(placed);
            const rest = aggregate && joins.get(aggregate.key);
            const points = [...cleaned(route?.points ?? []), ...cleaned(rest?.points ?? []).slice(1)];
            const [source, target] = [points[0], points.at(-1)];
            return source && target ? { ...placed, source, target, points } : placed;
        });
    }

    // 動いている途中の矩形に合わせて伸び縮みさせた道筋。道筋は考え直さない
    private routesAt(rects: Map<number, Rect>): Routes {
        const settled = (this.settledOutlines ??= new Map(this.frames.map((frame) => [frame, this.outlineOf(frame, this.targets)])));
        const rectOf = (on: AnchorOn, nodes: Map<number, Rect>, outlineOf: (frame: Frame) => Rect | null | undefined): Rect | undefined => {
            if ('node' in on) return nodes.get(on.node);
            const frame = 'frame' in on ? this.frames.find((item) => this.isFrameAt(item, on.frame)) : undefined;
            return (frame && outlineOf(frame)) ?? undefined;
        };
        const shiftOf = withHubShifts(
            this.routes,
            shiftsBetween(
                (on) => rectOf(on, this.targets, (frame) => settled.get(frame)),
                (on) => rectOf(on, rects, (frame) => this.outlineOf(frame, rects)),
            ),
        );
        return stretchedRoutes(this.routes, shiftOf, this.entering);
    }

    // 配置の結果のうち向きつきの経路の図だけの値を受け取り、毎こまの式に足す差を、止まったときの矩形 (targets) で覚える。
    // ほかの図 (nodeDirections が空) と、配置を外の関数が決めた図 (null) では全部空にする
    private takeDirected(result: DocumentLayout | null): void {
        this.nodeDirections = result?.nodeDirections ?? new Map();
        this.aggregates = result?.aggregates ?? [];
        this.frameRooms = new Map();
        this.nestedFrames = new Map();
        this.frameResiduals = new Map();
        this.outlineMemo = null;
        if (!result || this.nodeDirections.size === 0) return;
        const { frames } = result;
        for (const frame of frames) if (frame.room) this.frameRooms.set(frame, frame.room);
        if (this.frameRooms.size > 0) {
            for (const frame of frames) {
                const members = new Set(frame.members);
                this.nestedFrames.set(
                    frame,
                    frames.filter((inner) => inner !== frame && inner.level < frame.level && inner.members.every((id) => members.has(id))),
                );
            }
        }
        const formula = this.formulaOutlines(this.targets);
        for (const frame of frames) {
            const base = formula.get(frame);
            if (!frame.outline || !base) continue;
            const sides: Sides = {
                left: frame.outline.x - base.x,
                top: frame.outline.y - base.y,
                right: rectRight(frame.outline) - rectRight(base),
                bottom: rectBottom(frame.outline) - rectBottom(base),
            };
            if (Object.values(sides).some((value) => Math.abs(value) > 1e-6)) this.frameResiduals.set(frame, sides);
        }
        this.outlineMemo = null;
    }

    // 向きつきの図の枠の outline を、描く側の式で作る: frameOutline から始め、room のある図では内側の枠の outline を
    // NEST_STEP 広げた矩形を含むまで広げ、room の側の辺を「中身の端 + room」まで広げる (top と left はメンバーの矩形の端から)。内側の枠から順に作る
    private formulaOutlines(rects: Map<number, Rect>): Map<Frame, Rect | null> {
        const outlines = new Map<Frame, Rect | null>();
        const order = [...this.frames].sort((a, b) => a.level - b.level);
        for (const frame of order) {
            let outline = frameOutline(frame, rects);
            const nested = (this.nestedFrames.get(frame) ?? []).flatMap((inner) => outlines.get(inner) ?? []);
            if (outline) for (const inner of nested) outline = enclose(outline, inner, NEST_STEP);
            const room = this.frameRooms.get(frame);
            if (outline && room) {
                const members = frame.members.flatMap((id) => rects.get(id) ?? []);
                const content = [...members, ...nested];
                const { left = 0, top = 0, right = 0, bottom = 0 } = room;
                const sides: Sides = { left: outline.x, top: outline.y, right: rectRight(outline), bottom: rectBottom(outline) };
                if (left > 0) sides.left = Math.min(sides.left, Math.min(...members.map((rect) => rect.x)) - left);
                if (top > 0) sides.top = Math.min(sides.top, Math.min(...members.map((rect) => rect.y)) - top);
                if (right > 0) sides.right = Math.max(sides.right, Math.max(...content.map(rectRight)) + right);
                if (bottom > 0) sides.bottom = Math.max(sides.bottom, Math.max(...content.map(rectBottom)) + bottom);
                outline = withSides(outline, sides);
            }
            outlines.set(frame, outline);
        }
        return outlines;
    }

    // 向きつきの図の、この矩形の組で描く枠の outline (式の outline と、止まったときの差を足したもの)
    private directedOutlines(rects: Map<number, Rect>): { formula: Map<Frame, Rect | null>; drawn: Map<Frame, Rect | null> } {
        if (this.outlineMemo?.rects === rects) return this.outlineMemo;
        const formula = this.formulaOutlines(rects);
        const drawn = new Map<Frame, Rect | null>();
        for (const [frame, outline] of formula) {
            const sides = this.frameResiduals.get(frame);
            drawn.set(
                frame,
                outline && sides ? { x: outline.x + sides.left, y: outline.y + sides.top, width: outline.width - sides.left + sides.right, height: outline.height - sides.top + sides.bottom } : outline,
            );
        }
        this.outlineMemo = { rects, formula, drawn };
        return this.outlineMemo;
    }

    // 開閉の丸を持つノードか (Markdown の子がいる)
    private hasFold(id: number): boolean {
        return (this.childrenOf.get(id) ?? []).length > 0;
    }

    // 下線の中央から出る線の始点の y。上から下の範囲で開閉の丸を持つノードは丸の下の端、ほかは下線
    private exitY(id: number, rect: Rect): number {
        return this.nodeDirections.get(id) === 'TB' && this.hasFold(id) ? foldBottomY(rect) : rectBottom(rect);
    }

    // 横から出入りする線を、下線ではなく題の高さでつなぐノードか (左から右の範囲で、詳細を開いているノードと残像)
    private joinsAtTitle(id: number): boolean {
        return this.titles.get(id)?.open === true && this.directionOf(id) === 'LR';
    }

    // 題の 1 行目の真ん中の高さ
    private titleMiddleOf(id: number, rect: Rect): number {
        return rect.y + (this.titles.get(id)?.middle ?? TITLE_MIDDLE);
    }

    // 横から出入りする線をつなぐ高さ
    private joinHeightOf(id: number, rect: Rect): number {
        return this.joinsAtTitle(id) ? this.titleMiddleOf(id, rect) : rectBottom(rect);
    }

    // 描く枠の矩形。見えているメンバーが 1 つだけの枠も描き、見えているメンバーがなければ描かない (null)
    private outlineOf(frame: Frame, rects: Map<number, Rect>): Rect | null {
        if (this.nodeDirections.size > 0) return this.directedOutlines(rects).drawn.get(frame) ?? null;
        const outline = frameOutline(frame, rects);
        const shift = this.frameShifts.get(frame);
        if (!outline || !shift) return outline;
        return { ...outline, x: outline.x + shift.left, width: outline.width - shift.left + shift.right };
    }

    // core の outline と、同じ矩形から作った frameOutline の左右の辺の差。差のない枠は持たない
    private static shiftsOf(frames: Array<Frame & { outline: Rect | null }>, rects: Map<number, Rect>): Map<Frame, { left: number; right: number }> {
        const shifts = new Map<Frame, { left: number; right: number }>();
        for (const frame of frames) {
            const base = frameOutline(frame, rects);
            if (!frame.outline || !base) continue;
            const left = frame.outline.x - base.x;
            const right = frame.outline.x + frame.outline.width - (base.x + base.width);
            if (Math.abs(left) > 1e-6 || Math.abs(right) > 1e-6) shifts.set(frame, { left, right });
        }
        return shifts;
    }

    // 本体の前の余白を含めた矩形。余白は深さの方向の前 (左から右の範囲は左、上から下の範囲は上)
    private withGap(id: number, rect: Rect): Rect {
        const gap = this.gaps.get(id) ?? 0;
        if (this.nodeDirections.get(id) === 'TB') return { ...rect, y: rect.y - gap, height: rect.height + gap };
        return { ...rect, x: rect.x - gap, width: rect.width + gap };
    }

    // 文書が指定した枝の起点 (markdag.branches の順) ごとの線の色と名前。図の凡例の線の色の段もこれを出す。
    // 凡例に枝を出すかの指定 (legend.display) と ViewOptions.legend によらず、描いている枝の色を全部返す
    branchColors(): BranchColor[] {
        return (this.model?.branches ?? []).map((id) => ({
            id,
            label: this.nodes[id - 1]?.refText || `#${id}`,
            color: this.colorOf.get(id) ?? NO_BRANCH_COLOR,
        }));
    }

    // 凡例を作り直す。出す項目は文書の指定に従い、出すものがなければ要素を空にして隠す
    private syncLegend(): void {
        this.legend.replaceChildren();
        const model = this.model;
        if (!model || !this.options.legend) return;
        // 置く隅は文書の指定に従う。位置そのものはスタイルシートが決める
        this.legend.dataset.position = model.legendPosition;
        const list = document.createElement('ul');
        const branches = model.legend.includes('branches') ? this.branchColors() : [];
        if (branches.length > 0) {
            const note = document.createElement('li');
            note.className = 'mdag-legend-note';
            note.textContent = '線の色 = 出発ノードの枝の色';
            list.append(note);
        }
        for (const branch of branches) {
            const item = document.createElement('li');
            const sample = svgElement('svg');
            sample.setAttribute('width', '34');
            sample.setAttribute('height', '10');
            const line = svgElement('line', 'mdag-edge');
            for (const [name, value] of Object.entries({ x1: 2, y1: 5, x2: 32, y2: 5 })) line.setAttribute(name, String(value));
            line.style.stroke = branch.color;
            sample.append(line);
            item.append(sample, branch.label);
            list.append(item);
        }
        for (const group of model.legend.includes('groups') ? model.groups : []) {
            const item = document.createElement('li');
            const chip = document.createElement('i');
            chip.className = 'mdag-legend-chip';
            chip.style.background = group.color ?? 'transparent';
            item.append(chip);
            const logo = legendLogoHtml(group, this.iconContext());
            if (logo !== null) item.insertAdjacentHTML('beforeend', logo);
            item.append(`${group.label}${group.boundary ? ' (枠あり)' : ''}${group.defined ? '' : ' (定義なし)'}`);
            list.append(item);
        }
        if (list.childElementCount > 0) this.legend.append(list);
    }

    // ノードごとの色 (開閉によらず、閉じた枝の中のノードにも付ける)。枝の指定がなければ、文書順にノードごとに一覧の色を順に割り当てる。
    // 指定があれば起点に指定の順で割り当て、ほかのノードは親の色を継ぐ (起点の中の起点は自分の色)。どの起点の配下でもなければ NO_BRANCH_COLOR
    private assignColors(): void {
        const colorAt = (index: number): string => BRANCH_COLORS[index % BRANCH_COLORS.length] ?? NO_BRANCH_COLOR;
        const branches = this.model?.branches ?? [];
        this.colorOf = new Map();
        if (branches.length === 0) {
            for (const [index, node] of this.nodes.entries()) this.colorOf.set(node.id, colorAt(index));
            return;
        }
        const startColor = new Map(branches.map((id, index) => [id, colorAt(index)]));
        for (const node of this.nodes) {
            const inherited = node.parent === null ? undefined : this.colorOf.get(node.parent);
            this.colorOf.set(node.id, startColor.get(node.id) ?? inherited ?? NO_BRANCH_COLOR);
        }
    }

    // 最初に閉じるノード (文書順)。子のあるノードのうち、本文の折りたたみの印 (foldHint が 0 より大きい) があるか、
    // 配下まで閉じる印 (foldHint 2) の配下にあるか、深さが expandLevel (0 以上のとき) 以上のものを閉じる
    private computeInitialFold(expandLevel: number): Set<number> {
        const folded = new Set<number>();
        const foldAll = new Set<number>();
        for (const node of this.nodes) {
            const inherited = node.parent !== null && foldAll.has(node.parent);
            if (node.foldHint === 2 || inherited) foldAll.add(node.id);
            const byLevel = expandLevel >= 0 && node.depth >= expandLevel;
            if ((this.childrenOf.get(node.id) ?? []).length > 0 && (node.foldHint > 0 || inherited || byLevel)) folded.add(node.id);
        }
        return folded;
    }

    private scheduleUpdate(): void {
        if (this.sizeCheck !== 0) return;
        this.sizeCheck = requestAnimationFrame(() => {
            this.sizeCheck = 0;
            this.checkSizes();
        });
    }

    // 箱の大きさが前の配置のときから変わっていれば、配置をやり直す。画像が届いただけで、まだ届く画像があるなら、静かになるまで待つ
    private checkSizes(): void {
        const isOver = this.watchDocument();
        if (this.syncDrawnDiff()) {
            // 印を付けた所でアプリのコードが別の文書に替えていれば、配置は替えた側が済ませている
            if (!isOver()) this.update(this.options.animate);
            return;
        }
        if (this.measuredLayers().every((layer) => layer.querySelector('img') === null)) {
            this.applySizes();
            return;
        }
        const { changed, grown, byImages, remaining } = this.compareSizes();
        if (!changed) this.endImageHold();
        else if (!remaining || (grown ? !byImages : this.imageHold === null)) this.update(this.options.animate);
        else if (grown) this.holdForImages();
    }

    // 待ちを始めるか、延ばす
    private holdForImages(): void {
        const now = performance.now();
        const limit = this.imageHold?.limit ?? now + IMAGE_LIMIT;
        this.endImageHold();
        const timer = window.setTimeout(() => {
            this.applySizes();
        }, Math.min(IMAGE_QUIET, limit - now));
        this.imageHold = { timer, limit };
    }

    // 箱の大きさが前の配置のときから変わっていれば配置をやり直す。どちらでも、待ちはここで終わる
    private applySizes(): void {
        if (this.sizesChanged()) {
            this.update(this.options.animate);
            return;
        }
        // 今の大きさは前の配置のときと同じ。待っている間に見た大きさを忘れ、届いた画像を覚えて、次の変化を今の状態と比べる
        if (this.imageHold !== null) {
            this.seenSizes.clear();
            this.lookAtImages(this.measuredIds());
        }
        this.endImageHold();
    }

    private endImageHold(): void {
        if (this.imageHold === null) return;
        window.clearTimeout(this.imageHold.timer);
        this.imageHold = null;
    }

    // 待っている配置があれば今すぐ済ませ、覚えた親の倍率を忘れる。新しい配置で位置を決める操作が、始めに呼ぶ。
    // 配置を知らせる受け口が図を片付けたら false (呼んだ側は残りをやめる)
    private settle(): boolean {
        this.knownScale = null;
        if (this.imageHold !== null) this.applySizes();
        return !this.destroyed;
    }

    private visibleIds(): Set<number> {
        const visible = new Set<number>();
        for (const node of this.nodes) {
            if (node.parent === null || (visible.has(node.parent) && !this.folded.has(node.parent))) visible.add(node.id);
        }
        return visible;
    }

    // 配置に大きさを使う要素の番号 (見えているノードと、図に出している残像)、その箱、箱を持つ層
    private measuredIds(): Set<number> {
        const ids = this.visibleIds();
        for (const id of this.ghosts?.shown ?? []) ids.add(id);
        return ids;
    }

    private boxOf(id: number): HTMLElement | undefined {
        return this.boxes.get(id) ?? this.ghosts?.boxOf(id);
    }

    private measuredLayers(): HTMLElement[] {
        return this.ghosts === null ? [this.nodeLayer] : [this.nodeLayer, this.ghosts.element];
    }

    private sizesChanged(): boolean {
        // 測り直しは 1 度きりなので、箱の大きさが変わっていても済ませておく
        const isRelabeled = this.labelWidths.settle(this.labelWidthOf);
        const now = this.measuringNow();
        return (
            isRelabeled ||
            [...this.measuredIds()].some((id) => {
                const box = this.boxOf(id);
                return box !== undefined && this.lastSizes.get(id) !== this.sizeKeyOf(id, box, now);
            })
        );
    }

    // 箱の大きさを、前の配置のとき (changed) と、前に確かめたとき (grown) と比べ、今の大きさを覚える。
    // byImages は、前に確かめたときから変わった箱の全部に、その間に届いた画像があるか。remaining は、まだ届く画像があるか
    private compareSizes(): { changed: boolean; grown: boolean; byImages: boolean; remaining: boolean } {
        const measured = this.measuredIds();
        const { arrived, remaining } = this.lookAtImages(measured);
        const now = this.measuringNow();
        // 枠のラベルの幅の変化は、画像によるものではないので待たない
        const isRelabeled = this.labelWidths.settle(this.labelWidthOf);
        const result = { changed: isRelabeled, grown: isRelabeled, byImages: !isRelabeled, remaining };
        for (const id of measured) {
            const box = this.boxOf(id);
            if (!box) continue;
            const size = this.sizeKeyOf(id, box, now);
            const last = this.lastSizes.get(id);
            if (size !== last) result.changed = true;
            if (size === (this.seenSizes.get(id) ?? last)) continue;
            this.seenSizes.set(id, size);
            result.grown = true;
            if (!arrived.has(id)) result.byImages = false;
        }
        return result;
    }

    // 見えているノードの中の画像を確かめて覚える。arrived は、前に確かめたあとに届いて、図に出ている大きさが変わった画像のあるノード。
    // 幅と高さの決まった画像は、届いても箱を変えないので入れない。読めなかった画像も、もう届かないので大きさが分かったものとする。
    // 隠した詳細の中の画像も、届いても箱を変えないので、まだ届く画像に数えない
    private lookAtImages(visible: ReadonlySet<number>): { arrived: Set<number>; remaining: boolean } {
        const arrived = new Set<number>();
        let remaining = false;
        for (const image of this.measuredLayers().flatMap((layer) => [...layer.querySelectorAll('img')])) {
            const element = image.closest<HTMLElement>('.mdag-node');
            const id = (element && this.ghosts?.idOf(element)) ?? Number(element?.dataset.id);
            if (!visible.has(id)) continue;
            const known = image.complete || image.naturalWidth > 0;
            const size = `${image.offsetWidth}x${image.offsetHeight}`;
            const seen = this.seenImages.get(image);
            if (known && seen?.known === false && seen.size !== size) arrived.add(id);
            if (!known && isLaidOut(image)) remaining = true;
            this.seenImages.set(image, { known, size });
        }
        return { arrived, remaining };
    }

    private measuringNow(): MeasuringNow {
        const [animated, moving] = [new Set<Element>(), new Set<Element>()];
        for (const animation of this.measuredLayers().flatMap((layer) => layer.getAnimations({ subtree: true }))) {
            const { effect } = animation;
            if (!(effect instanceof KeyframeEffect) || (this.drawnDiff !== null && isDiffMotion(animation))) continue;
            const box = effect.target?.closest('.mdag-box');
            if (!box) continue;
            animated.add(box);
            if (!isPaintOnly(effect)) moving.add(box);
        }
        let row: number | null | undefined;
        return { animated, moving, usualRow: () => (row === undefined ? (row = rowHeightOf(this.nodeLayer)) : row) };
    }

    // ノードの箱の大きさ (はみ出した中身を含み、図の拡大縮小の影響を受けない整数の px)。中で CSS の動きが続く箱は、
    // 読む時刻ではみ出しが変わって配置のやり直しのたびに大きさが変わるので、はみ出しを含まない箱そのものの大きさを使う
    private sizeOf(box: HTMLElement, { animated }: MeasuringNow): [number, number] {
        return animated.has(box) ? [box.offsetWidth, box.offsetHeight] : [box.scrollWidth, box.scrollHeight];
    }

    // 配置のやり直しがいるかを比べる文字。詳細を開いているノードと、1 行目が高いノードでは、箱の大きさが同じでも題の場所が変わると
    // 線のつなぎ方が変わるので、題の場所も入れる
    // title は、もう測った題の場所 (既定と同じなら null)。省けばここで測る
    private sizeKeyOf(id: number, box: HTMLElement, now: MeasuringNow, title: MeasuredTitle | null = this.titlesOf([[id, box]], now).get(id) ?? null): string {
        const size = this.sizeOf(box, now).join('x');
        return title && (title.open || title.middle !== TITLE_MIDDLE) ? `${size}@${title.middle},${title.right}` : size;
    }

    // 題の 1 行目の場所。残像は、箱の真ん中の高さで線につなぐ
    private titlesOf(boxes: Iterable<readonly [number, HTMLElement]>, { moving, usualRow }: MeasuringNow): Map<number, MeasuredTitle> {
        const targets = [...boxes].flatMap(([id, box]) => (id > 0 ? [{ id, box, open: this.opensDetails(id, box), isMoving: moving.has(box) }] : []));
        return measureTitles(targets, usualRow);
    }

    // 詳細をノードの中に出しているか (差分で丸ごと消えた詳細も、出していれば含める)
    private opensDetails(id: number, box: HTMLElement): boolean {
        const node = this.nodes[id - 1];
        return node !== undefined && this.detailsModeOf(node) === 'always' && box.querySelector('.mdag-details') !== null;
    }

    // 枠のラベルの幅を、groups の並びの番号ごとに。初めて測った幅は、描いた直後で書体がそろっていないことがあるので、次のコマで測り直す
    private measureLabels({ groups }: GraphModel): Map<number, number> {
        const context = this.iconContext();
        const labels = groups.flatMap((group, index): Array<[number, string]> => (group.boundary ? [[index, `${group.label}\n${frameLabelParts(group, 0, 0, '', context).textX}`]] : []));
        const widths = this.labelWidths.widthsOf(labels, this.labelWidthOf);
        if (this.labelWidths.hasFresh) this.scheduleUpdate();
        return widths;
    }

    private readonly labelWidthOf = (index: number): number => {
        const group = this.model?.groups[index];
        return group ? this.measureFrameLabel(group, 0, 0, this.iconContext()).width : 0;
    };

    // 閉じていたノードの DOM は、初めて表示されるときに作る。閉じたあとは消さずに display: none で残す。
    // 層に入れるのは呼んだ側 (文書の順の所に置く)
    private ensureElement(node: OutlineNode): HTMLDivElement {
        const existing = this.elements.get(node.id);
        if (existing) return existing;
        const model = this.model;
        const element = document.createElement('div');
        element.className = 'mdag-node';
        element.dataset.id = String(node.id);
        element.dataset.depth = String(node.depth);
        // 原文の行の範囲 (「開始,終了」。0 始まりで、終了の行は含まない)。エディタの行と行き来するための手がかり
        if (node.lines) element.dataset.lines = `${node.lines.start},${node.lines.end}`;
        if (node.milestone) element.dataset.milestone = '';
        if (node.task) {
            element.dataset.task = node.task.state;
            // 順にない状態はクリックで変わらないので、押せる見た目にしない
            if (!this.taskCycle().includes(taskMarkOf(node.task.state))) element.dataset.taskFixed = '';
            if (this.isDimmed(node)) element.dataset.dimmed = '';
        }
        this.applyNodeModes(node, element);
        // 閉じた枝の中にいる間に選ばれていたノードは、見えるようになって要素を作るときに印を付ける
        if (this.selection.has(node.id)) element.toggleAttribute('data-selected', true);
        this.applySearchMarks(node.id, element);
        const outer = document.createElement('div');
        outer.className = 'mdag-outer';
        const box = document.createElement('div');
        box.className = 'mdag-box';
        box.addEventListener(
            'pointerdown',
            (event) => {
                if (!isOnTagLink(event)) this.hooks.onNodePointerDown?.(node, event);
            },
            { capture: true },
        );

        // ノードの中のカスタム要素は、中身を入れた所と、差分の印を付けた所で動く。そこで文書が替わったら、この要素は前の文書のもの。
        // 印は、替わった文書のものを付けないよう、中身を入れたあとに見てから控える
        const isOver = this.watchDocument();
        const content = document.createElement('div');
        content.className = 'mdag-content';
        content.innerHTML = withIconMarks(node.html, this.iconContext());
        if (isOver()) return element;
        // 薄れている間に初めて描くノードには、差分の印を付けない
        const marks = this.diff.shown === null ? null : this.marks;
        // 印を外したあとの中身で、題と続きを分け直す。外すのは付けた逆の順なので、先に頼んでおくと最後になる
        if (marks && this.diff.nodeOf(node.id)) marks.onEnd(() => this.arrange(node, box));
        const bands = model && groupBands(model, node.id);
        if (bands) box.append(bands);
        marks?.bands(node.id, box);
        const held = marks?.content(node, content) ?? [];
        marks?.node(node.id, element, [content]);
        if (node.task) wrapTaskLabel(content);
        marks?.milestone(node.id, content);
        for (const part of [content, ...held]) wrapEmoji(part);
        this.listenContent(node, content);
        // 詳細の引用ブロックは、内容の中の書かれた位置にある。開いて表示する場合はその場に出て、ノードの大きさに含まれるので、
        // 配置もそのぶん広がる。タスクのノードでは、詳細の文のクリックも内容のクリックとして、タスクの切り替えになる
        box.append(content);
        // 色のないグループは、文字のラベルで常に見せる
        const labels = model && groupLabels(model, node.id);
        if (labels) box.append(labels);
        marks?.labels(node.id, box);
        for (const line of box.querySelectorAll<HTMLElement>(':scope > .mdag-labels')) wrapEmoji(line);
        // タグは本文に書いたとおりに見せる。always ならノードの中、hover と click なら詳細と同じ吹き出しの中 (どちらに出すかは CSS が決める)
        const hasTags = (model?.tagsOf.get(node.id)?.length ?? 0) > 0;
        if (hasTags) {
            element.dataset.hasTags = '';
            const tagLabels = document.createElement('span');
            tagLabels.className = 'mdag-tags';
            this.fillTags(tagLabels, node.id);
            this.listenTagClicks(tagLabels, () => node, 'node');
            // タグの行は内容の外にあるので、リンクの上の押下は、ここで内容と同じように止める
            if (model?.tagsOf.get(node.id)?.some(({ links }) => links !== undefined)) {
                for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dblclick']) tagLabels.addEventListener(type, this.shieldTagLink);
            }
            box.append(tagLabels);
        }
        if (marks) this.addGoneParts(node, element, box, marks);
        this.arrange(node, box);
        if (node.details !== null) element.dataset.hasDetails = '';
        if (node.details !== null || hasTags) this.addPopoverTrigger(node, box);
        const badge = document.createElement('span');
        badge.className = 'mdag-id';
        badge.textContent = `#${node.id}`;
        element.append(badge);
        if (isOver()) return element;

        // 飾りの受け口が図を片付けることがあるので、監視はその前に始める (片付けが監視を止めたあとに始めると、残り続ける)
        this.observer.observe(box);
        this.applyDecoration(node, element, box);
        // 飾りの受け口が文書を替えたら、この要素は前の文書のもの。新しい文書の同じ番号のノードとして控えない
        if (isOver()) return element;
        this.restoreChecks(node.id, box);
        outer.append(box);
        element.append(outer);
        this.elements.set(node.id, element);
        this.boxes.set(node.id, box);
        return element;
    }

    // 内容の要素 (題と、縦に並べたタグの下の続き) の、押下、クリック、ダブルクリックの受け口
    private listenContent(node: OutlineNode, content: HTMLElement): void {
        // ノードの中の操作が、パンやダブルクリックでのズームにならないようにする
        for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dblclick']) content.addEventListener(type, this.shieldContent);
        // チェックボックスは、箱だけでなく文字をクリックしても切り替わるようにする
        content.addEventListener('click', (event) => this.handleTextClick(node, content, event));
        content.addEventListener('dblclick', (event) => {
            if (isOnGoneLine(event)) return;
            const onDetails = event.target instanceof Element && event.target.closest('.mdag-details') !== null;
            this.hooks.onNodeDoubleClick?.(node, onDetails ? 'details' : 'label', event);
        });
    }

    // タグを題の下に縦に並べる文書か (markdag.tags.direction)
    private stacksTags(): boolean {
        return this.model?.tagDirection === 'TB';
    }

    // 題のあとのまとまりを、今の中身とタグの行に合わせて分けるか、内容の要素に戻す
    private arrange(node: OutlineNode, box: HTMLElement): void {
        const after = arrangeContent(box, this.stacksTags());
        if (after) this.listenContent(node, after);
    }

    // 詳細が丸ごと消えたか、付いていたタグが全部消えたノードを、差分を出している間だけ、それらのあるノードとして扱う。
    // 消えたタグだけの行を足し、今の詳細もタグもないノードなら、吹き出しも開けるようにする
    private addGoneParts(node: OutlineNode, element: HTMLElement, box: HTMLElement, marks: NodeMarks): void {
        const gone = this.goneParts(node);
        if (gone.length === 0) return;
        if (gone.includes('details')) {
            element.dataset.hasDetails = 'gone';
            marks.onEnd(() => delete element.dataset.hasDetails);
        }
        if (gone.includes('tags')) {
            element.dataset.hasTags = 'gone';
            const line = document.createElement('span');
            line.className = 'mdag-tags';
            line.dataset.diffOnly = '';
            this.fillTags(line, node.id);
            marks.onEnd(addGoneLine(box, line, this.stacksTags()));
            marks.onEnd(() => delete element.dataset.hasTags);
        }
        if (node.details === null && this.tagCount(node) === 0) marks.onEnd(this.addPopoverTrigger(node, box));
    }

    // 詳細とタグはノードには表示せず、印だけを出す。ノードに重ねると吹き出しを出し、印のクリックで出したままにする。
    // 印を出すかどうかは、見せ方に合わせて CSS が決める。返す関数は、足したものを外す
    private addPopoverTrigger(node: OutlineNode, box: HTMLElement): () => void {
        const mark = document.createElement('button');
        mark.type = 'button';
        mark.className = 'mdag-note-mark';
        mark.setAttribute('aria-label', '詳細を表示');
        for (const type of ['pointerdown', 'mousedown', 'touchstart', 'dblclick']) mark.addEventListener(type, stop);
        mark.addEventListener('click', () => {
            if (this.popoverPinned && this.popoverNode === node) this.hidePopover();
            else if (this.opensPopover(node)) this.showPopover(node, true);
        });
        box.append(mark);
        const enter = (event: PointerEvent): void => {
            if (this.popoverPinned || this.popoverTriggerOf(node) !== 'hover' || !this.opensPopover(node)) return;
            // 検索で図が動き、止まっているポインタの下へ来ただけのノードは、見る人が指したものとしない
            if (this.searchListener?.isOpen && this.isPointerStill(event)) return;
            window.clearTimeout(this.popoverTimer);
            this.popoverTimer = window.setTimeout(() => {
                // 待っている間に既読か見せ方の切り替えで出すものがなくなったら、前のノードの吹き出しだけを閉じる (重ねたときに、閉じる待ちを取り消している)
                if (this.opensPopover(node)) this.showPopover(node, false);
                else this.hidePopover();
            }, 250);
        };
        const leave = (): void => this.scheduleHidePopover();
        box.addEventListener('pointerenter', enter);
        box.addEventListener('pointerleave', leave);
        return () => {
            mark.remove();
            box.removeEventListener('pointerenter', enter);
            box.removeEventListener('pointerleave', leave);
        };
    }

    // ノードの文字の上の押下とダブルクリックを、図の領域 (パンとズーム) へ伝えない。
    // ただし、中ボタンでパンする設定では、文字の上からの中ボタンのドラッグもパンにするので、中ボタンの mousedown は通す
    private readonly shieldContent = (event: Event): void => {
        if (isOnGoneLine(event)) return;
        if (event.type === 'mousedown' && (event as MouseEvent).button === 1 && this.dragToPanAllows('middle')) return;
        event.stopPropagation();
    };

    private readonly shieldTagLink = (event: Event): void => {
        if (isOnTagLink(event)) this.shieldContent(event);
    };

    // ロゴの SVG を入れる (null は引けなかった)。入れたものが変わったら、その ref を使うノードだけロゴを描き直す。
    // 文書を差し替えても置き場は残る (同じ ref をもう一度解決しなくてよい)
    setIconSvg(ref: string, svg: string | null): void {
        if (this.destroyed) return;
        if (!this.iconSvgs.set(ref, svg) || this.logos.get(ref) !== undefined) return;
        this.redrawLogos(ref);
        // 図の外でロゴを出す側 (凡例のパネルなど) が、描き直したあとの置き場から引き直せるように知らせる
        this.hooks.onIconSvg?.(ref);
    }

    // グループの icon のロゴの要素を、呼ぶたびに新しく作って返す (図の外の凡例のパネル向け。引けたロゴと絵文字は図の凡例の行と同じもの)。
    // SVG がまだ届いていなければ中身のない置き場の要素で、届いたら onIconSvg で知らせる (呼び直すとロゴが入る)。
    // 表にない alias と引けなかった SVG は書いたとおりの文字。icon のないグループと知らない id は null
    groupLogo(id: string): Element | null {
        const group = this.model?.groups.find((item) => item.id === id);
        const html = group ? groupLogoHtml(group, this.iconContext()) : null;
        if (html === null) return null;
        const holder = document.createElement('span');
        holder.innerHTML = html;
        const logo = holder.firstElementChild;
        logo?.remove();
        return logo;
    }

    // その ref のロゴを使う所 (ノード、開いている吹き出し、枠、凡例) を、今の置き場の中身で描き直す
    private redrawLogos(ref: string): void {
        const { model, marks } = this;
        const context = this.iconContext();
        if (!model || (!context && !marks)) return;
        const uses = (node: OutlineNode): boolean =>
            (context !== null && nodeIconRefs(node, model.tagsOf.get(node.id) ?? [], model).has(ref)) || (marks?.usesLogo(node.id, ref) ?? false);
        for (const [id, element] of this.elements) {
            const node = this.nodes[id - 1];
            if (!node || !uses(node)) continue;
            this.redrawIconMarks(element.querySelectorAll<HTMLElement>('.mdag-content .mdag-icon[data-icon]'), context);
            const box = this.boxes.get(id);
            const tagLabels = box && tagLineOf(box);
            if (tagLabels) this.redrawTagLine(tagLabels, id);
        }
        // 開いている吹き出しも、同じくその場で差し替える (作り直すと beforeDetailsShow / onDetailsShow がもう一度呼ばれるため)。
        // node.html は詳細の引用ブロックも含むので、nodeIconRefs で詳細の ref も拾える
        const shown = this.popoverNode;
        if (shown && !this.popover.hidden && uses(shown)) {
            const marks = [...this.popover.querySelectorAll<HTMLElement>('.mdag-details .mdag-icon[data-icon]')].filter((mark) => !mark.closest('.mdag-popover-tags'));
            this.redrawIconMarks(marks, context);
            const line = this.popover.querySelector<HTMLElement>('.mdag-popover-tags');
            if (line) this.redrawTagLine(line, shown.id);
            // ロゴが入ると吹き出しの大きさが変わるので置き直す。下に入りきらなくなると開いたまま上へ跳ぶが、それでよいとしている
            this.positionPopover();
        }
        this.ghosts?.redrawLogo(ref);
        this.showMotion(this.displayed, this.animation === 0);
        // 枠と凡例は、そのロゴを使うグループがあるときだけ作り直す。枠は今表示している位置で描き直す
        if (groupIconRefs(model).has(ref)) {
            this.labelWidths.refresh();
            this.syncLegend();
            this.drawFrames(this.displayed);
            this.drawGround(this.displayed);
            // 枠のラベルの幅がロゴのぶん変わるので、枠のラベルに重ねた要素を置き直す
            this.placeOverlays();
        }
        this.scheduleUpdate();
        this.askRepaint();
    }

    // 本文の印 (と、前に描いたロゴ) を、今の置き場の中身で描き直す。差分で消えた中身のロゴは、前のドキュメントの絵にする
    private redrawIconMarks(marks: Iterable<HTMLElement>, context: IconRenderContext | null): void {
        for (const mark of marks) {
            const used = this.marks === null || mark.closest('[data-diff-only]') === null ? context : this.marks.baseIcons;
            if (used) redrawIconMark(mark, used);
        }
    }

    // ロゴを引く文脈。markdag.icons も、ロゴの対応のあるタグのキーも、icon を書いたグループもない文書では null (今までどおり文字だけで描く)
    private iconContext(): IconRenderContext | null {
        const model = this.model;
        if (!model) return null;
        const used = model.icons.aliases.size > 0 || model.tagKeys.some((def) => def.icon !== undefined || def.icons !== undefined) || model.groups.some((group) => group.icon !== undefined);
        if (!used) return null;
        return {
            icons: model.icons,
            svgOf: (ref) => {
                const given = this.logos.get(ref);
                return given === undefined ? this.iconSvgs.get(ref) : given;
            },
        };
    }

    // ノードの中のタグと、吹き出しのタグの行の両方に使う。タグごとの要素 (.mdag-tag[data-tag-key]) に分けるのは、縦に並べる図と、
    // 押したタグが分かるようにする GUI 編集 (interaction が edit) のとき。並び、間の空白 1 つ、文字とロゴは分けないときと同じ
    private fillTags(tagLabels: HTMLElement, id: number): void {
        fillTagLine(tagLabels, ...this.tagLineContentOf(id));
        this.marks?.tags(tagLabels, id);
        wrapEmoji(tagLabels);
    }

    // 描いてあるタグの行のロゴを、今の置き場の中身に合わせる。リンクの <a> は、描いてあるものを残す
    private redrawTagLine(tagLabels: HTMLElement, id: number): void {
        const { marks } = this;
        const wasMarked = marks?.clear(tagLabels) ?? false;
        redrawTagLogos(tagLabels, ...this.tagLineContentOf(id));
        if (marks !== null) {
            // 印は、絵文字を囲む前の文字に付ける
            unwrapEmoji(tagLabels);
            marks.tags(tagLabels, id, wasMarked);
        }
        wrapEmoji(tagLabels);
    }

    private tagLineContentOf(id: number): TagLineContent {
        const style = { isStacked: this.stacksTags(), isEditing: this.options.interaction === 'edit' };
        return [this.model?.tagsOf.get(id) ?? [], this.model?.tagKeys ?? [], this.iconContext(), style];
    }

    // 描いてあるタグ (ノードの中と、開いている吹き出しの中) を、今の interaction の分け方で作り直す
    private refillTags(): void {
        for (const { line, id } of this.tagLines()) this.fillTags(line, id);
    }

    private tagLines(): Array<{ line: HTMLElement; id: number }> {
        const lines: Array<{ line: HTMLElement; id: number }> = [];
        for (const [id, box] of this.boxes) {
            const line = tagLineOf(box);
            if (line) lines.push({ line, id });
        }
        const shown = this.popoverNode;
        const line = shown && !this.popover.hidden ? this.popover.querySelector<HTMLElement>('.mdag-popover-tags') : null;
        if (shown && line) lines.push({ line, id: shown.id });
        return lines;
    }

    // タグの要素のクリックを、GUI 編集のときだけ onTagClick で知らせる。
    // area はノードの中のタグの行か吹き出しで、相手のノードはクリックの時点で引く。押した所から 4px より動いて離したものはクリックにしない。
    // リンクの付いた値のクリックは、移るだけにする
    private listenTagClicks(area: HTMLElement, nodeOf: () => OutlineNode | null, place: 'node' | 'popover'): void {
        let press: { x: number; y: number } | null = null;
        area.addEventListener('pointerdown', (event) => (press = { x: event.clientX, y: event.clientY }));
        area.addEventListener('click', (event) => {
            const moved = movedFrom(press, event);
            press = null;
            const tag = event.target instanceof Element ? event.target.closest<HTMLElement>('.mdag-tag') : null;
            const node = nodeOf();
            if (moved || !node || this.options.interaction !== 'edit' || !tag || !area.contains(tag) || isOnTagLink(event)) return;
            if (!tag.parentElement?.matches('.mdag-tags, .mdag-popover-tags')) return;
            this.hooks.onTagClick?.(node, tag.dataset.tagKey ?? '', place, event);
        });
    }

    // 飾りを付け直す。フックの外の状態が変わって、返す飾りが変わったときに呼ぶ
    refreshDecorations(): void {
        const isOver = this.watchDocument();
        for (const [id, element] of this.elements) {
            const node = this.nodes[id - 1];
            const box = this.boxes.get(id);
            if (node && box) this.applyDecoration(node, element, box);
            // 飾りの受け口が文書を替えたら、新しい要素の飾りは、作ったときに聞き終えている
            if (isOver()) return;
        }
        this.showMotion(this.displayed, this.animation === 0);
        this.scheduleUpdate();
    }

    // decorateNode が返したものをノードに反映する。前に付けたものは先に外す
    private applyDecoration(node: OutlineNode, element: HTMLElement, box: HTMLElement): void {
        const previous = this.decorations.get(node.id);
        if (previous?.className) element.classList.remove(...previous.className.split(/\s+/).filter(Boolean));
        const known = box.querySelector(':scope > .mdag-badge');
        if (known !== null) {
            known.remove();
            matchParts(box);
        }
        const isOver = this.watchDocument();
        const decoration = this.hooks.decorateNode?.(node) ?? null;
        // 受け口が文書を替えたら、控えはもう新しい文書のもの。前の文書のノードの飾りを入れない
        if (isOver()) return;
        this.decorations.delete(node.id);
        if (decoration === null) {
            box.removeAttribute('title');
            return;
        }
        this.decorations.set(node.id, decoration);
        if (decoration.className) element.classList.add(...decoration.className.split(/\s+/).filter(Boolean));
        if (decoration.title) box.title = decoration.title;
        else box.removeAttribute('title');
        if (decoration.badge) {
            const badge = document.createElement('span');
            badge.className = 'mdag-badge';
            badge.textContent = decoration.badge;
            box.append(badge);
            matchParts(box);
        }
    }

    // ノードの文字 (内容か、開いて表示した詳細) のクリックを、チェックの切り替えに読み替える。
    // タスクのノードでは、タスクを切り替える。ただし、自分の操作を持つ入れ子の部分の中のクリックは、その部分のものとして扱い、
    // タスクは切り替えない。タスクでないノードでは、HTML で直接書いたチェックボックスを切り替える。
    // GUI 編集では、タスクを切り替えるのは先頭の状態の絵のクリックだけ (文字と詳細のクリックは編集の操作に使う)
    private handleTextClick(node: OutlineNode, area: HTMLElement, event: MouseEvent): void {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || isOnGoneLine(event) || target.closest(INTERACTIVE) || (window.getSelection()?.toString() ?? '') !== '') return;
        // 先頭の絵は、同じ段落に自分の操作を持つものがあっても、タスクとして扱う
        const onIcon = node.task !== null && onTaskIcon(area, target);
        const zone = node.task ? (onIcon ? null : findNestedZone(area, target)) : area;
        const toggles = zone === null && (this.options.interaction !== 'edit' || onIcon);
        const { parsed } = this;
        this.hooks.onNodeClick?.(node, toggles);
        // 受け口が図を片付けたか、文書を替えた。押したノードは前の文書のものなので、続きをしない
        if (this.destroyed || this.parsed !== parsed) return;
        if (toggles) this.hooks.onToggleTask?.(node, this.taskCycle());
        else if (zone !== null) findLoneCheckbox(zone, target, zone === area && area.parentElement ? contentParts(area.parentElement) : [zone])?.click();
    }

    private detailsMode(): DisplayMode {
        return this.options.details === 'auto' ? (this.model?.detailsMode ?? 'hover') : this.options.details;
    }

    private tagMode(): TagDisplayMode {
        return this.model?.tagDisplay ?? 'always';
    }

    private taskCycle(): readonly TaskMark[] {
        return this.model?.taskCycle ?? DEFAULT_TASK_CYCLE;
    }

    // 薄く表示するノードか (文書の markdag.tasks.dim.states にある状態のタスク)
    private isDimmed(node: OutlineNode): boolean {
        return node.task !== null && (this.model?.taskDim.states ?? []).includes(node.task.state);
    }

    // そのノードでの詳細の見せ方。薄く表示するノードでは、文書の markdag.tasks.dim.details が keep でなければそちらに従う
    private detailsModeOf(node: OutlineNode): NodeDetailsMode {
        const override = this.isDimmed(node) ? (this.model?.taskDim.details ?? 'keep') : 'keep';
        return override === 'keep' ? this.detailsMode() : override;
    }

    // そのノードでのタグの見せ方。文書が never なら薄いノードでも出さない (文書が隠したものは出さない)
    private tagModeOf(node: OutlineNode): TagDisplayMode {
        const base = this.tagMode();
        const override = this.isDimmed(node) ? (this.model?.taskDim.tags ?? 'keep') : 'keep';
        return base === 'never' || override === 'keep' ? base : override;
    }

    // 吹き出しを出すきっかけ。詳細とタグのどちらかが hover なら、ノードに重ねただけで出す
    private popoverTriggerOf(node: OutlineNode): 'hover' | 'click' {
        return this.detailsModeOf(node) === 'hover' || this.tagModeOf(node) === 'hover' ? 'hover' : 'click';
    }

    // 詳細かタグを吹き出しに入れる見せ方か (ノードの中に出すのでも、出さないのでもないとき)。タグは、詳細を中に開くノードではいつも中に出す
    private usesPopover(node: OutlineNode, part: PopoverPart): boolean {
        const [details, tags] = [this.detailsModeOf(node), this.tagModeOf(node)];
        return part === 'details' ? details === 'hover' || details === 'click' : (tags === 'hover' || tags === 'click') && details !== 'always';
    }

    private tagCount(node: OutlineNode): number {
        return this.model?.tagsOf.get(node.id)?.length ?? 0;
    }

    private detailsInPopover(node: OutlineNode): boolean {
        return node.details !== null && this.usesPopover(node, 'details');
    }

    // 吹き出しに入れるタグがあるか (印を出すかの判断にも使う)
    private tagsInPopover(node: OutlineNode): boolean {
        return this.usesPopover(node, 'tags') && this.tagCount(node) > 0;
    }

    // 開いている吹き出しを、開いたままにできるか
    private hasPopoverBody(node: OutlineNode): boolean {
        return this.detailsInPopover(node) || this.tagsInPopover(node) || this.goneInPopover(node).length > 0;
    }

    // 吹き出しを新しく開けるか
    private opensPopover(node: OutlineNode): boolean {
        return this.detailsInPopover(node) || this.tagsInPopover(node) || this.goneToOpen(node).length > 0;
    }

    // 差分で、前にはあって、今のノードにはもう 1 つもないもの: 丸ごと消えた詳細と、全部消えたタグ
    private goneParts(node: OutlineNode): PopoverPart[] {
        const { details, tags } = this.diff.nodeOf(node.id) ?? {};
        return [
            ...(node.details === null && details && hasDrawnContent(details.content) ? (['details'] as const) : []),
            ...(this.tagCount(node) === 0 && tags && tags.length > 0 ? (['tags'] as const) : []),
        ];
    }

    // そのうち、吹き出しで見せるもの。薄れている間も、開いている吹き出しには残っている
    private goneInPopover(node: OutlineNode): PopoverPart[] {
        return this.goneParts(node).filter((part) => this.usesPopover(node, part));
    }

    // そのうち、これから開く吹き出しに入れるもの。薄れ始めたら、すぐ消えるので入れない
    private goneToOpen(node: OutlineNode): PopoverPart[] {
        return this.diff.shown === null ? [] : this.goneInPopover(node);
    }

    // 見せ方は CSS で切り替える。always ではノードの中の詳細を表示し、印と吹き出しは使わない。タグも同じ仕組みで出し分ける。
    // 図の根の属性は文書の指定で、ノードの属性はそのノードでの実効の値 (薄いノードでは文書の指定と違うことがある)
    private applyDetailsMode(): void {
        this.host.setAttribute('data-details', this.detailsMode());
        this.host.setAttribute('data-tags', this.tagMode());
        // 既定の向きも付ける。横に並べる図では付けない
        this.host.setAttribute('data-tag-direction', this.stacksTags() ? 'TB' : null);
        for (const [id, element] of this.elements) {
            const node = this.nodes[id - 1];
            if (node) this.applyNodeModes(node, element);
        }
        this.ghosts?.refreshModes();
        if (this.popoverNode && !this.hasPopoverBody(this.popoverNode)) this.hidePopover();
    }

    private applyNodeModes(node: OutlineNode, element: HTMLElement): void {
        element.dataset.details = this.detailsModeOf(node);
        element.dataset.tags = this.tagModeOf(node);
    }

    // isDropped は、図の差し替えが出し直すときに、問い合わせの中で文書が替わったかを見る関数
    private showPopover(node: OutlineNode, pinned: boolean, byUser = true, isDropped: () => boolean = () => false): void {
        // 差し替えで前の図を片付けている間は、開かない (消える図のノードなので、開くと前の中身が新しい図に残る)
        if (this.unfinished !== null && this.unfinished.stage !== 'received') return;
        if (this.hooks.beforeDetailsShow?.(node, pinned, byUser) === false) return;
        if (isDropped()) return;
        window.clearTimeout(this.popoverTimer);
        this.releasePopoverHeight();
        if (this.popoverNode) this.elements.get(this.popoverNode.id)?.removeAttribute('data-pinned');
        this.popoverNode = node;
        this.popoverPinned = pinned;
        this.popoverByUser = byUser;
        this.elements.get(node.id)?.toggleAttribute('data-pinned', pinned);
        const turn = (this.popoverTurn += 1);
        // 前の中身か新しい中身のカスタム要素が、吹き出しを閉じたか、もう 1 度開いた (同じノードを開き直したときと、文書を替えて閉じたときを含む)。
        // どれも、あとからのほうを残す
        const isGone = (): boolean => this.popoverTurn !== turn;
        this.clearPopoverMarks();
        // 開いて表示する場合の詳細と同じ要素を入れて、見た目をそろえる。タグも詳細の一部として、そのあとに並べる
        const body = document.createElement('div');
        body.className = 'mdag-details mdag-content';
        // 詳細の :alias: とタグの行のロゴは、ノードの中と同じ描き方で、ここで入れる (引けないものは文字のまま)
        body.innerHTML = this.detailsInPopover(node) ? withIconMarks(node.details ?? '', this.iconContext()) : '';
        if (isGone()) return;
        const { marks } = this;
        const gone = this.goneToOpen(node);
        const undos: Array<() => void> = [];
        this.popoverUndo = () => runAll(undos.splice(0));
        if (marks !== null && (this.detailsInPopover(node) || gone.includes('details'))) {
            const undoDetails = marks.popover(body, node);
            if (undoDetails) undos.push(undoDetails);
            marks.popoverLogos(node.id, body);
            undos.push(() => marks.clear(body));
        }
        const isLost = gone.includes('tags');
        if (isLost || this.tagsInPopover(node)) {
            const line = document.createElement('p');
            line.className = 'mdag-popover-tags';
            this.fillTags(line, node.id);
            body.append(line);
            if (marks !== null) undos.push(() => marks.clear(line));
            if (isLost) {
                line.dataset.diffOnly = '';
                undos.push(() => line.remove());
            }
        }
        if (isGone()) return;
        // 前の中身を外す所でもアプリのコードが動くので、入れる前にもう 1 度見る (替えたあとの吹き出しの中身と並べない)
        removeChildren(this.popover);
        if (isGone()) return;
        this.popover.append(body);
        if (isGone()) return;
        // どのノードの吹き出しかを要素にも示す (見た目と操作は変えない)
        this.popover.dataset.id = String(node.id);
        this.popover.hidden = false;
        this.positionPopover();
        this.hooks.onDetailsShow?.(node, pinned, byUser);
        this.askRepaint();
    }

    private scheduleHidePopover(): void {
        if (this.popoverPinned) return;
        window.clearTimeout(this.popoverTimer);
        this.popoverTimer = window.setTimeout(() => this.hidePopover(), 200);
    }

    private hidePopover(): void {
        const isOver = this.watchDocument();
        window.clearTimeout(this.popoverTimer);
        const closed = this.closePopover();
        // 閉じる途中で別の吹き出しが開いたら、開いたままの切り替えと同じで、閉じたことは知らせない
        if (closed && !isOver() && this.popoverNode === null) this.hooks.onDetailsHide?.(closed.node, closed.pinned);
    }

    // 吹き出しを閉じて、閉じたものを返す (開いていなければ null)。外へは知らせない。
    // 別のノードに重ねて開くのを待っている途中なら、その待ちは続ける (差分が消えて閉じるときに、移った先を開くため)
    private closePopover(): { node: OutlineNode; pinned: boolean } | null {
        const shown = this.popoverNode;
        const pinned = this.popoverPinned;
        if (shown) this.elements.get(shown.id)?.removeAttribute('data-pinned');
        this.popoverNode = null;
        this.popoverPinned = false;
        this.popoverTurn += 1;
        this.popover.hidden = true;
        this.popover.removeAttribute('data-id');
        this.releasePopoverHeight();
        // 中身は次に開くまで残るので、差分の印は閉じるときに外す (中のカスタム要素が動くので、閉じ終えてから外す)
        this.clearPopoverMarks();
        return shown && { node: shown, pinned };
    }

    private clearPopoverMarks(): void {
        const undo = this.popoverUndo;
        this.popoverUndo = null;
        undo?.();
    }

    // 検索が長い吹き出しに付けた高さの上限を外す
    private releasePopoverHeight(): void {
        if (!this.popover.hasAttribute('data-search-tall')) return;
        this.popover.removeAttribute('data-search-tall');
        this.popover.style.maxHeight = '';
    }

    // タイトルのすぐ下に、タイトルの左端にそろえて置く (開いて表示する場合の詳細と同じ位置)。
    // 下に入りきらなければタイトルの上に置き、左右は図の領域の中に収める。
    // 表示位置を動かして見せている途中は、着いたときに出る側に出したまま動かす (途中で上と下が入れ替わると、跳んで見える)
    private positionPopover(): void {
        const content = this.popoverNode ? wholeContentOf(this.boxes.get(this.popoverNode.id)) : null;
        if (!content || this.popover.hidden) return;
        const scale = Math.max(1, this.zoomScale);
        const area = this.whilePlacing(() => this.clientSpace(this.root));
        this.popoverScale = area.scale;
        const anchor = this.pushing.aside(() => rectWithin(content, area));
        const width = this.popover.offsetWidth * scale;
        const height = this.popover.offsetHeight * scale;
        const below = anchor.y + anchor.height + 2 * scale;
        const rest = this.atRest(anchor);
        const fitsBelow = rest.y + rest.height + 2 * scale + height <= area.height;
        const top = fitsBelow ? below : Math.max(4, anchor.y - height - 2 * scale);
        const left = Math.min(Math.max(4, anchor.x - 7 * scale), Math.max(4, area.width - width - 4));
        this.popover.style.transform = `translate(${left}px, ${top}px) scale(${scale})`;
    }

    // dropped は、文書の差し替えが先に外した選択。配置でなくなった選択と一緒に、ここで外へ知らせる
    private update(animate: boolean, dropped: DroppedChoice = { edge: null, group: null }): void {
        // 前のノードを外している途中は、描くものがない (描くと、外したノードが戻る)
        if (this.destroyed || this.unfinished?.stage === 'emptied') return;
        // どの理由の配置も今の大きさを読むので、待ちはここで終わる。受け口を呼ぶ前に終えて、その中の操作がもう一度配置しないようにする
        this.endImageHold();
        const { model } = this;
        if (!model || this.nodes.length === 0) return this.announceDropped(dropped);
        const isOver = this.watchDocument();
        if (this.popoverNode && !this.visibleIds().has(this.popoverNode.id)) this.hidePopover();
        // 閉じた知らせの受け口が、図を片付けたか、文書を替えた。枝を開閉しただけなら、替わった開閉で続ける
        if (isOver()) return;
        this.syncDrawnDiff();
        if (isOver()) return this.announceDropped(dropped);
        const visible = this.visibleIds();
        this.arrangeElements(visible, isOver);
        // 要素を作って入れる途中のアプリのコード (飾りの受け口、ノードの中のカスタム要素) が、図を片付けたか、文書を替えた。
        // 描くのは替えた側が済ませている
        if (isOver()) return this.announceDropped(dropped);

        const override = this.options.layoutOverride;
        const { part } = this.diff;
        // 差分の短い文字は、箱の大きさに入るので、測る前に今の開閉に合わせる
        const seen = part === null ? null : this.seenOf(part);
        const countedParents = (seen && this.marks?.showChips(seen, this.boxes)) ?? new Set<number>();
        const ghosts = seen && this.showGhosts(seen, override === null);
        const now = this.measuringNow();
        const boxes = [...this.measuredIds()].flatMap((id): Array<[number, HTMLElement]> => {
            const box = this.boxOf(id);
            return box ? [[id, box]] : [];
        });
        const sizes = new Map(boxes.map(([id, box]) => [id, this.sizeOf(box, now)]));
        const sizeOf = (id: number): [number, number] => sizes.get(id) ?? [0, 0];
        const input: LayoutInput = {
            name: 'view',
            nodes: this.nodes.map((node) => {
                const [width, height] = sizeOf(node.id);
                return { id: node.id, label: node.refText, width, height, groups: node.groups };
            }),
            treeEdges: this.nodes.flatMap((node) => (node.parent === null ? [] : [{ source: node.parent, target: node.id }])),
            relations: model.relations,
            suppressRootLine: model.suppressRootLine,
            folded: [...this.folded],
        };

        const titles = this.titlesOf(boxes, now);
        for (const [id, box] of boxes) this.lastSizes.set(id, this.sizeKeyOf(id, box, now, titles.get(id) ?? null));
        this.seenSizes.clear();
        this.lookAtImages(this.measuredIds());
        // 残像には下線がないので、線は箱の真ん中の高さでつなぐ
        for (const id of ghosts?.shown ?? []) {
            const [width, height] = sizeOf(id);
            titles.set(id, { middle: height / 2, right: width, open: true, boxed: true });
        }
        this.titles = titles;
        this.labels = this.measureLabels(model);
        const measured = { titles, labels: this.labels };

        const started = performance.now();
        let graph: VisibleGraph;
        this.ghostEdges = [];
        if (override === null) {
            // 射影、枠のまとまり、枠の配置は Rust が 1 回の呼び出しで行う。まとまりにできる枠は箱として 1 回で置く。
            // まとまりにできない枠があるときだけ、前回の張り出しのぶんだけ間隔を空けて上限の回数まで配置し直し、入り込みの一番少ない回を採る
            // 消した線は、残った線の道筋が決まったあとに、位置を動かさずに道筋だけを求める
            const gone = (seen && this.drawnDiff?.lines.goneIn(seen, (id) => visible.has(id) || (ghosts?.shown.has(id) ?? false))) ?? [];
            const options = { ...(model.direction === undefined ? {} : { direction: model.direction }), measured, ...(gone.length === 0 ? {} : { extraLines: gone }) };
            const withGhosts = ghosts && layoutWithGhosts(input, model, options, ghosts.placed, { shown: ghosts.shown, sizeOf: ({ id }) => sizeOf(id) });
            const result = withGhosts?.layout ?? layoutDocument(input, model, options);
            graph = result.graph;
            this.layoutParents = withGhosts?.layoutParent ?? graph.layoutParent;
            this.ghostEdges = withGhosts?.ghostEdges ?? [];
            this.frames = result.frames;
            this.targets = result.rects;
            this.gaps = result.gaps;
            this.edges = result.edges;
            this.takeDirected(result);
            this.takeRoutes(result.routing, this.edges, gone);
            this.frameShifts = this.nodeDirections.size === 0 ? MarkdagView.shiftsOf(result.frames, result.rects) : new Map();
        } else {
            graph = project(input);
            this.layoutParents = graph.layoutParent;
            const result = override(graph);
            // 配置の関数の中で、図が片付いたか、文書が替わった。描くのは替えた側が済ませている
            if (isOver()) return this.announceDropped(dropped);
            this.targets = result.rects;
            this.gaps = new Map();
            this.edges = result.edges;
            // この方式は兄弟の並びを配置の結果で決めるので、枠のまとまりも結果から作る (枠の余白は間隔に反映されない)。
            // 並びは射影の結果が要るので、射影と枠の呼び出しを分ける (射影は 2 回行う)
            const siblings = new Map<number, number[]>();
            for (const [child, parent] of graph.layoutParent) siblings.set(parent, [...(siblings.get(parent) ?? []), child]);
            for (const list of siblings.values()) list.sort((a, b) => (result.rects.get(a)?.y ?? 0) - (result.rects.get(b)?.y ?? 0));
            this.frames = projectAndFrames(input, model, siblings).frames;
            this.frameShifts = new Map();
            this.takeDirected(null);
            const placedOf = new Map(result.edges.map((placed) => [this.edgeKey(placed), placed]));
            const direction = model.direction === undefined ? {} : { direction: model.direction };
            this.takeRoutes(
                routeDocument(input, model, result.rects, { ...direction, measured }),
                graph.edges.map((edge) => placedOf.get(this.edgeKey({ edge }))),
            );
        }
        const layoutMs = performance.now() - started;
        this.graph = graph;
        this.dropMissingChoice(dropped);
        if (seen) this.syncDiffLines(seen);
        this.syncEdgeElements();
        // 線の強調の目印を図を置いた要素に書いた所で、アプリのコードが別の配置を済ませていれば、開閉の丸はその配置のもの
        if (!isOver() && this.graph === graph) this.syncControls(graph, countedParents);

        this.announceDropped(dropped);
        // 受け口が図を片付けたか、文書を替えた
        if (isOver()) return;
        // 外へは、ドキュメントのノードの分だけを渡す
        const ownOnly = <T>(values: Map<number, T>): Map<number, T> => (ghosts === null ? values : new Map([...values].filter(([id]) => id > 0)));
        // 受け口の中で別の配置が済んでいれば、その配置を知らせたあとなので、前の配置は知らせない
        if (this.graph === graph) this.hooks.onLayout?.({
            totalNodes: this.nodes.length,
            visibleNodes: graph.nodes.length,
            layoutMs,
            excludedEdges: graph.edges.filter((edge) => edge.excludedFromLayout).length,
            rects: ownOnly(this.targets),
            edges: this.edges,
            gaps: ownOnly(this.gaps),
            graph,
        });
        // 受け口が図を片付けたか、文書を替えた
        if (isOver()) return;
        // 受け口の中で別の配置が済んでいれば、動きと描き直しはそちらが始めている。動かさずに描く配置は、続けて測る操作があるので、
        // そちらの動きの途中なら動き終えた形にする
        if (this.graph !== graph && (animate || this.animation === 0)) return;
        this.animateToTargets(animate && override === null && this.displayed.size > 0);
        this.askRepaint();
    }

    // 見えているノードの要素を作り、全部を文書の順に並べる。途中で図が片付くか文書が替わったら (isOver) やめる
    private arrangeElements(visible: ReadonlySet<number>, isOver: () => boolean): void {
        let previous: Element | null = null;
        for (const node of this.nodes) {
            const shown = visible.has(node.id);
            const element: HTMLElement | undefined = shown ? this.ensureElement(node) : this.elements.get(node.id);
            if (isOver()) return;
            if (!element) continue;
            element.style.display = shown ? '' : 'none';
            if (!shown) for (const media of element.querySelectorAll<HTMLMediaElement>('video, audio')) media.pause();
            // 次のノードの飾りの受け口が、ここまでのノードをページから探せるように、作るたびに入れる
            placeAfter(this.nodeLayer, previous, element);
            if (isOver()) return;
            previous = element;
        }
    }

    private syncDiffLines(seen: VisibleDiff): void {
        const keyed = (placed: PlacedEdge): { key: string; placed: PlacedEdge } => ({ key: this.edgeKey(placed), placed });
        this.drawnDiff?.lines.sync({
            seen,
            edges: this.edges.map(keyed),
            aggregates: this.aggregates,
            ghostEdges: this.ghostEdges.filter(isTreeLine).map(keyed),
            gone: this.goneLines,
            isPlaced: (id) => this.targets.has(id),
        });
    }

    // 今の開閉で図に出す残像の要素を用意する。出す残像がなければ null
    private showGhosts(seen: VisibleDiff, isPlaceable: boolean): GhostLayer | null {
        const { ghosts } = this;
        if (ghosts === null) return null;
        ghosts.show(isPlaceable ? shownGhosts(ghosts.plan, seen) : new Set());
        return ghosts.shown.size > 0 ? ghosts : null;
    }

    // 選んでいた線やグループが、今の配置と文書にあるとは限らない。なければ選択を解き、外した入れ物を dropped に足す。
    // 線は、枝を閉じて消えたか、端が替わって別の線になったときもなくなる。グループは、属するノードが文書にあるかで決まり、枝の開閉ではなくならない
    // (代表のグループがなくなったら一緒に強調していたものも解き、残りのうちなくなったものは黙って落とす)
    private dropMissingChoice(dropped: DroppedChoice): void {
        if (this.selectedEdge !== null && !this.find(this.selectedEdge)) dropped.edge = this.edgeChoice = { key: null };
        if (this.selectedGroup === null) return;
        const ids = this.membersOnly(this.groupChoice.ids);
        if (ids.length === 0) dropped.group = this.groupChoice = { ids };
        else if (ids.length !== this.groupChoice.ids.length) this.groupChoice = { ids };
    }

    // 図の側の都合で外した選択を、外へ知らせる。間に動いた受け口が選び直していれば、その操作が知らせているので知らせない
    private announceDropped({ edge, group }: DroppedChoice): void {
        if (edge !== null && this.edgeChoice === edge) this.tellDropped('onSelectEdge');
        if (group !== null && this.groupChoice === group) this.tellDropped('onSelectGroup');
    }

    // 知らせるのは配置の途中で、選択を外したのは呼んだ側の操作ではない。受け口の例外で、ほかの受け口、配置、差し替えの残りが
    // 止まらないように、受け口ごとに捕まえる
    private tellDropped(name: 'onSelectEdge' | 'onSelectGroup'): void {
        for (const holder of [this.own, ...this.added.map(({ listeners }) => listeners)]) {
            if (this.destroyed) return;
            try {
                holder[name]?.(null, false);
            } catch (error) {
                console.error(`markdag: 選択がなくなった知らせ (${name}) の受け口が例外を投げました`, error);
            }
        }
    }

    private edgeKey = (placed: Pick<PlacedEdge, 'edge'>): string => `${placed.edge.kind}:${placed.edge.source}>${placed.edge.target}`;

    // 矢印の色は線ごとに変わるので、色ごとに marker を作る。色は枝の色の一覧に限られるので、数は増え続けない
    private markerFor(color: string): string {
        let id = this.markers.get(color);
        if (id === undefined) {
            id = `${this.markerPrefix}${this.markers.size}`;
            this.markers.set(color, id);
            const marker = arrowMarker(id);
            for (const head of marker.querySelectorAll('path')) head.style.fill = color;
            this.edgeLayer.prepend(marker);
        }
        return `url(#${id})`;
    }

    // 矢じりの参照。足した線では、差分の線の層にある矢じりを使う。色ごとの矢じりは、差分がなくなったあとと同じ番号になるように、使わなくても作る
    private arrowFor(color: string, mark: EdgeMark | undefined): string {
        const own = this.markerFor(color);
        return mark === 'added' && this.drawnDiff && this.diff.shown !== null ? this.drawnDiff.lines.addedArrow : own;
    }

    // 線と集約の要素を、今の配置の線にそろえる。足りないものを作り、なくなったものを外してから、1 回で描いたときと同じ順に並べる
    private syncEdgeElements(): void {
        const wanted = new Set(this.edges.map(this.edgeKey));
        for (const [key, { casing, path, hit, badge }] of this.edgeElements) {
            if (wanted.has(key)) continue;
            for (const element of [casing, path, hit, badge]) element?.remove();
            this.edgeElements.delete(key);
        }
        this.removeStaleAggregates();
        this.matchRelationsLook();
        const pressable = this.edgesPressable();
        for (const placed of this.edges) {
            const key = this.edgeKey(placed);
            const { edge } = placed;
            const isTree = edge.kind === 'tree';
            let elements = this.edgeElements.get(key);
            if (!elements) {
                // 関係の線は、交差したときの上下が分かるように、背景の色で縁取ってから描く。
                // 縁取りは自分より前に描いた線を覆うので、線と対にして、線のすぐ前に置く
                const casing = isTree ? null : svgElement('path', 'mdag-edge-casing');
                elements = { path: svgElement('path', 'mdag-edge'), casing, hit: null, badge: null };
                for (const element of [casing, elements.path]) if (element) element.dataset.key = key;
                this.edgeElements.set(key, elements);
            }
            const { path } = elements;
            // 押せるかは文書の指定と interaction で決まり、interaction を切り替えたら足すか外す
            if (pressable && !elements.hit) {
                elements.hit = this.createEdgeHit(key, this.edgeTitleOf(placed));
                elements.drawn = undefined;
            } else if (!pressable && elements.hit) {
                elements.hit.remove();
                elements.hit = null;
            }
            path.dataset.kind = edge.excludedFromLayout ? 'excluded' : edge.kind;
            path.classList.toggle('mdag-layout-link', placed.isLayoutLink);
            // 木の線は行き先 (子) の色、関係の線は出発のノードの色。配置の計算から外した線は専用の色。
            // 集約に入る線は元の項目たちの共通の親の枝の色で、矢じりは集約点から行き先への 1 本にだけ付ける
            const aggregate = this.aggregateOfEdge(placed);
            const color = edge.excludedFromLayout
                ? 'var(--markdag-edge-excluded)'
                : (this.colorOf.get(aggregate ? aggregate.commonParent : isTree ? edge.target : edge.source) ?? NO_BRANCH_COLOR);
            path.style.stroke = color;
            path.style.strokeWidth = isTree ? String(this.plainWidthOf(placed)) : '';
            const mark = this.drawnDiff?.lines.markOf(key);
            setDiffMark(path, mark);
            if (!isTree && !aggregate) path.setAttribute('marker-end', this.arrowFor(color, mark));
            else if (aggregate) path.removeAttribute('marker-end');

            const members = edge.memberRelationIndexes.length;
            if (members > 1) {
                if (!elements.badge) {
                    elements.badge = svgElement('text', 'mdag-edge-badge');
                    elements.badge.dataset.key = key;
                }
                elements.badge.style.fill = color;
                elements.badge.textContent = `×${members}`;
                setDiffMark(elements.badge, mark);
            } else if (elements.badge) {
                elements.badge.remove();
                elements.badge = null;
            }
        }
        this.syncAggregateElements(pressable);
        this.trunks.sync(this.trunkOwners());
        this.arrangeEdges();
        // 重ねている線は、押す帯がページにある線だけを指す (帯がなくなると、カーソルが離れた知らせは来ない)
        const isGone = (key: string | null): boolean => key !== null && !(this.edgeElements.get(key) ?? this.aggregateElements.get(key))?.hit;
        if (isGone(this.hoveredHit) || isGone(this.hoveredEdge)) this.hoveredHit = this.hoveredEdge = null;
        this.applyHighlight();
    }

    // 線の層の並び。線 1 本ごとに縁取り、線、押す帯、×N が隣り合い、まとまりの幹がその前か後ろに入る。そのあとに集約 1 つごとに縁取り、線、押す帯、丸。
    // 線を押す帯は線のすぐ後ろ、集約の丸は入ってくる線の全部より後ろになる
    private arrangeEdges(): void {
        this.lineOrder = drawingOrder(
            this.edges.map((placed) => {
                const key = this.edgeKey(placed);
                return { key, source: placed.edge.source, isTree: isTreeLine(placed), width: this.plainWidthOf(placed), bundle: this.routes.lines.get(key)?.bundle };
            }),
        );
        const lines = this.lineOrder.flatMap((item): ReadonlyArray<Element | null> => {
            if ('trunk' in item) return this.trunks.elementsOf(item.trunk);
            const elements = this.edgeElements.get(item.line);
            return elements ? [elements.casing, elements.path, elements.hit, elements.badge] : [];
        });
        const joins = this.aggregateKeys().flatMap((key) => {
            const elements = this.aggregateElements.get(key);
            return elements ? [elements.casing, elements.path, elements.hit, elements.point] : [];
        });
        // 矢じりと下線は、層の先頭に置いたままにする
        let previous: Element | null = null;
        for (let head = this.edgeLayer.firstElementChild; head?.matches('marker, .mdag-underline'); head = head.nextElementSibling) previous = head;
        for (const element of [...lines, ...joins]) {
            if (element === null) continue;
            placeAfter(this.edgeLayer, previous, element);
            previous = element;
        }
    }

    // 強調していないときの線の太さ。ツリーの線は子の深さで決まり、relations の線は CSS に書いた太さと同じ
    private plainWidthOf({ edge }: PlacedEdge): number {
        return edge.kind === 'tree' ? LAYOUT_DEFAULTS.lineWidth(this.nodes[edge.target - 1]?.depth ?? 1) : RELATION_WIDTH;
    }

    // 幹のあるまとまりごとの、親とその色
    private trunkOwners(): Map<number, TrunkOwner> {
        return new Map(
            this.edges.filter(isTreeLine).flatMap((placed) => {
                const route = this.routes.lines.get(this.edgeKey(placed));
                const { source: parent } = placed.edge;
                return route ? [[route.bundle, { parent, color: this.colorOf.get(parent) ?? NO_BRANCH_COLOR }] as const] : [];
            }),
        );
    }

    // 図の線の、今の見た目
    private lookOf(line: DrawnRoute): LineLook | null {
        const { key } = line.route;
        const elements = this.edgeElements.get(key) ?? this.aggregateElements.get(key);
        if (!elements) return null;
        const { path, casing } = elements;
        // 差分の印は、選択と検索の強調と、今離すと消える線に譲る
        const mark = this.dimsLines || this.lineLooks.size > 0 ? undefined : this.drawnDiff?.lines.markOf(key);
        const opacity = path.style.opacity === '' ? 1 : Number(path.style.opacity);
        return {
            line,
            opacity,
            // Firefox は単位を付けて返す
            width: path.style.strokeWidth === '' ? RELATION_WIDTH : Number.parseFloat(path.style.strokeWidth),
            isSelected: this.edgeLevels.get(key) === 2,
            isMarked: mark !== undefined,
            // ほかの線を選んでいて薄くした間は、選んだ線に譲る
            isWhole: opacity === 1 && this.lineLooks.has(key),
            isAside: mark === 'added' && this.diff.shown !== null,
            hasCasing: casing !== null && casing.style.opacity !== '0',
            arrow: path.getAttribute('marker-end'),
        };
    }

    // relations の線 (始点と行き先の組) を、今離すと消える線の見た目にする。空の並びで全部を元に戻す。閉じた枝の配下の線は、見えている祖先どうしの
    // 1 本にまとまっているので、元の線が 1 本でも入っていればその 1 本を変える。集約点から行き先への 1 本は、集約点に入る線が 1 本ずつ
    // 見えていて、残る線も使うので、入る線の全部が入っているときだけ変える。枝の開け閉めでまとまり方が替わると、当たる線も替わる。
    // 番号で指すので、ドキュメントを差し替えると消える
    /** @internal */
    setRelationsLook(lines: ReadonlyArray<{ source: number; target: number }>): void {
        if (lines.length === 0 && this.relationsLook === null) return;
        this.relationsLook = new Set(lines.map(({ source, target }) => `${source}>${target}`));
        this.syncEdgeElements();
        if (lines.length === 0) this.relationsLook = null;
        this.applyHighlight();
    }

    // setRelationsLook に当たる線を、今の線のまとまり方で決め直す
    private matchRelationsLook(): void {
        const ends = this.relationsLook;
        if (ends === null) return;
        for (const key of this.lineLooks) this.dropLineLook(key);
        const relations = this.model?.relations ?? [];
        const isChosen = (index: number): boolean => {
            const relation = relations[index];
            return relation !== undefined && ends.has(`${relation.source}>${relation.target}`);
        };
        const membersOf = (index: number): readonly number[] => this.edges[index]?.edge.memberRelationIndexes ?? [];
        const chosen = [
            ...this.edges.flatMap((placed, index) => (membersOf(index).some(isChosen) ? [this.edgeKey(placed)] : [])),
            ...this.aggregates.flatMap(({ key, edges }) => (edges.flatMap(membersOf).every(isChosen) ? [key] : [])),
        ];
        for (const key of chosen) this.lineLooks.add(key);
    }

    // 線の見た目を元に戻す。色と太さは、線の要素をそろえ直すと元に戻る
    private dropLineLook(key: string): void {
        this.lineLooks.delete(key);
        const path = (this.edgeElements.get(key) ?? this.aggregateElements.get(key))?.path;
        if (!path) return;
        Object.assign(path.style, { strokeDasharray: '', strokeLinecap: '' });
        path.removeAttribute('data-blink');
    }

    // 今離すと消える線の見た目を、線の要素に付ける
    private dressLines(): void {
        for (const key of this.lineLooks) {
            const path = (this.edgeElements.get(key) ?? this.aggregateElements.get(key))?.path;
            if (!path) continue;
            path.setAttribute('data-blink', '');
            Object.assign(path.style, REMOVED_LINE);
        }
    }

    // 重なりの中で濃さや色の違う線があり、1 か所を 1 本だけに描かせる図か
    private isShaded(): boolean {
        return this.dimsLines || this.drawnDiff !== null || this.lineLooks.size > 0;
    }

    // 線の重なりを、今の見た目に合わせて描き分ける: 線ごとの描かない所、幹、縁取り、矢じり、集約点の丸。
    // 線の形か見た目が変わるたびに呼ぶ。新しい配置をまだ描いていなければ、すぐあとに描くときに任せる。
    // onlyHover なら、前に描き分けたときから見た目の変わった線のまわりだけを描き分け直す
    private refreshShares(onlyHover = false): void {
        if (this.settledRoutes === null) return;
        this.dressLines();
        const { lines, joins, bundles } = this.drawnRoutes;
        const looks = new Map([...lines, ...joins].flatMap(([key, line]) => {
            const look = this.lookOf(line);
            return look ? [[key, look] as const] : [];
        }));
        const partsOf = (part: PaintedPart['part'], keys: readonly string[]): PaintedPart[] => keys.flatMap((key) => looks.get(key) ?? []).map((look) => ({ look, part }));
        const treesOf = (bundle: number): string[] => (bundles.get(bundle) ?? []).flatMap(({ route }) => (route.role === 'tree' ? [route.key] : []));
        const parts = [
            ...this.lineOrder.flatMap((item) => ('trunk' in item ? partsOf('trunk', treesOf(item.trunk)) : partsOf('line', [item.line]))),
            ...partsOf('line', this.aggregates.map(({ key }) => key)),
        ];
        const trunks = new Map([...bundles.keys()].map((bundle) => [
            bundle,
            treesOf(bundle).flatMap((key) => {
                const path = this.edgeElements.get(key)?.path;
                return path ? [{ key, opacity: path.style.opacity, width: path.style.strokeWidth, mark: this.drawnDiff?.lines.markOf(key) }] : [];
            }),
        ]));
        const isSettled = this.drawnRoutes === this.settledRoutes;
        const known = onlyHover && isSettled && this.painted?.routes === this.drawnRoutes ? this.painted : null;
        const fresh = known ? repaints(parts, this.isShaded(), known.looks) : linePaints(parts, this.isShaded());
        const paints = known ? new Map([...known.paints, ...fresh]) : fresh;
        this.painted = { looks, parts, trunks, paints, routes: this.drawnRoutes };
        for (const [key, { dashes, casingDashes, showsArrow }] of fresh) {
            const elements = this.edgeElements.get(key) ?? this.aggregateElements.get(key);
            if (!elements) continue;
            writeAttribute(elements.path, 'stroke-dasharray', dashes);
            if (elements.casing) writeAttribute(elements.casing, 'stroke-dasharray', casingDashes);
            const color = this.lineLooks.has(key) ? REMOVED_LINE.stroke : undefined;
            const markerEnd = !showsArrow ? 'none' : color !== undefined && elements.path.hasAttribute('marker-end') ? this.markerFor(color) : '';
            if (elements.path.style.markerEnd !== markerEnd) elements.path.style.markerEnd = markerEnd;
        }
        for (const [bundle, lines] of trunks) if (!known || lines.some(({ key }) => fresh.has(key))) this.paintTrunk(bundle, (key) => paints.get(key)?.trunk);
        this.showPoints();
    }

    // 動きの続きのコマで、見た目の変わっていない線の、形で変わる分だけを描き分け直す。before は前のコマの線。
    // 濃さや色の違う線がある図では、だれが描くかが形で替わるので使わない
    private followShares(before: DrawnRoutes): void {
        if (!this.painted) return;
        const { looks, parts, trunks } = this.painted;
        const { lines, joins, bundles } = this.drawnRoutes;
        for (const [key, look] of looks) {
            const line = lines.get(key) ?? joins.get(key);
            if (!line) continue;
            const { until, drawn } = look.line;
            look.line = line;
            const path = (this.edgeElements.get(key) ?? this.aggregateElements.get(key))?.path;
            if (path && (line.until !== until || line.drawn.length !== drawn.length)) writeAttribute(path, 'stroke-dasharray', plainDashes(line));
        }
        for (const [key, dashes] of casingDashes(parts)) {
            const casing = (this.edgeElements.get(key) ?? this.aggregateElements.get(key))?.casing;
            if (casing) writeAttribute(casing, 'stroke-dasharray', dashes);
        }
        for (const bundle of trunks.keys()) if (bundles.get(bundle) !== before.bundles.get(bundle)) this.paintTrunk(bundle);
        this.showPoints();
    }

    // まとまりの幹を描く。rangesOf は、描く所を線ごとに絞るとき
    private paintTrunk(bundle: number, rangesOf?: (key: string) => Range[] | undefined): void {
        this.trunks.paint(
            bundle,
            (this.painted?.trunks.get(bundle) ?? []).flatMap(({ key, ...look }) => {
                const line = this.drawnRoutes.lines.get(key);
                return line && line.until > 0 ? [{ ...look, line: { drawn: line.drawn, until: line.until, ranges: rangesOf?.(key) } }] : [];
            }),
        );
    }

    // 元の項目が同じ集約は、集約点が 1 か所に重なる。丸は 1 つだけを見せ、押すのもその丸で受ける
    private showPoints(): void {
        const shown = shownPoints(
            this.aggregates.flatMap(({ key }) => {
                const [elements, line] = [this.aggregateElements.get(key), this.drawnRoutes.joins.get(key)];
                if (!elements || !line) return [];
                const { opacity } = elements.point.style;
                const isAdded = !this.dimsLines && this.drawnDiff?.lines.markOf(key) === 'added';
                return [{ key, place: line.route.points[0]?.join() ?? key, isAdded, isSelected: this.edgeLevels.get(key) === 2, opacity: opacity === '' ? 1 : Number(opacity) }];
            }),
        );
        for (const [key, { point }] of this.aggregateElements) {
            const visibility = shown.has(key) ? '' : 'hidden';
            if (point.style.visibility !== visibility) point.style.visibility = visibility;
        }
    }

    // なくなった集約の 1 本と丸を外す
    private removeStaleAggregates(): void {
        const keys = new Set(this.aggregateKeys());
        for (const [key, { casing, path, hit, point }] of this.aggregateElements) {
            if (keys.has(key)) continue;
            for (const element of [casing, path, hit, point]) element?.remove();
            this.aggregateElements.delete(key);
        }
    }

    // 集約ごとの、集約点から行き先への 1 本 (縁取り、線、押す帯) と集約点の丸。配置のたびに足りないものを足す
    private syncAggregateElements(pressable: boolean): void {
        for (const aggregate of this.aggregates) {
            const { key } = aggregate;
            const text = this.aggregateTitleOf(aggregate);
            let elements = this.aggregateElements.get(key);
            if (!elements) {
                const casing = svgElement('path', 'mdag-edge-casing');
                const path = svgElement('path', 'mdag-edge mdag-edge-aggregate');
                const point = svgElement('circle', 'mdag-aggregate-point');
                for (const element of [casing, path, point]) element.dataset.key = key;
                path.dataset.kind = 'aggregate';
                point.setAttribute('r', String(AGGREGATE_POINT_RADIUS));
                // 丸は、見せているものの線を選ぶ
                this.listenEdgePress(point, key, () => key);
                elements = { casing, path, hit: null, point };
                this.aggregateElements.set(key, elements);
            }
            if (pressable && elements.hit) {
                // 同じ集約でも、枝の開け閉めで元の項目 (代表するノード) が替わる
                const title = elements.hit.querySelector('title');
                if (title) title.textContent = text;
            } else if (pressable) {
                elements.hit = this.createEdgeHit(key, text);
                elements.drawn = undefined;
            } else if (!pressable && elements.hit) {
                elements.hit.remove();
                elements.hit = null;
            }
            elements.point.toggleAttribute('data-pressable', pressable);
            const color = this.colorOf.get(aggregate.commonParent) ?? NO_BRANCH_COLOR;
            elements.path.style.stroke = color;
            const mark = this.drawnDiff?.lines.markOf(key);
            for (const element of [elements.path, elements.point]) setDiffMark(element, mark);
            elements.path.setAttribute('marker-end', this.arrowFor(color, mark));
            elements.point.style.fill = color;
        }
    }

    // 線が入る集約 (集約に入らない線では undefined)
    private aggregateOfEdge(placed: PlacedEdge): PlacedAggregate | undefined {
        return placed.aggregate === undefined ? undefined : this.aggregates[placed.aggregate];
    }

    private aggregateByKey(key: string | null): PlacedAggregate | undefined {
        return key === null || !key.startsWith(AGGREGATE_KEY_PREFIX) ? undefined : this.aggregates.find((aggregate) => aggregate.key === key);
    }

    private nodeName(id: number): string {
        return this.nodes[id - 1]?.refText || `#${id}`;
    }

    private edgeTitleOf(placed: PlacedEdge): string {
        const kind = placed.edge.kind === 'tree' ? '枝' : placed.edge.kind;
        return `${this.nodeName(placed.edge.source)} → ${this.nodeName(placed.edge.target)} (${kind})`;
    }

    private aggregateTitleOf(aggregate: PlacedAggregate): string {
        return `${aggregate.sources.map((id) => this.nodeName(id)).join(', ')} → ${this.nodeName(aggregate.target)} (join)`;
    }

    // 線をクリックできるようにする帯。細い線は狙いにくいので、線に沿って幅を広げた透明な帯を重ねる。
    // 帯は線の層の中に置くので、ノードの箱 (上の層) と重なったところでは、ノードのクリックが優先される
    private createEdgeHit(key: string, text: string): SVGPathElement {
        const hit = svgElement('path', 'mdag-edge-hit');
        hit.dataset.key = key;
        const title = svgElement('title');
        title.textContent = text;
        hit.append(title);
        this.listenEdgePress(hit, key, (event) => this.pickAt(event, key));
        return hit;
    }

    private titleOfKey(key: string): string {
        const aggregate = this.aggregateByKey(key);
        if (aggregate) return this.aggregateTitleOf(aggregate);
        const placed = this.find(key);
        return placed ? this.edgeTitleOf(placed) : '';
    }

    // 押せる線を、描いた順に
    private *pressableLines(): Generator<{ key: string; drawn: Drawn }> {
        for (const item of this.lineOrder) {
            const line = 'line' in item && this.edgeElements.get(item.line)?.hit ? this.drawnRoutes.lines.get(item.line) : undefined;
            if (line) yield { key: line.route.key, drawn: line.drawn };
        }
        for (const { key } of this.aggregates) {
            const line = this.aggregateElements.get(key)?.hit ? this.drawnRoutes.joins.get(key) : undefined;
            if (line) yield { key, drawn: line.drawn };
        }
    }

    // own の帯の上の、この場所で選ぶ線。押す帯は隣の線の上まで広がり、共有している所では重なるので、いちばん近い線を選び、
    // 同じ近さなら上に見えている線にする。own の線から遠い場所 (場所のない合成のイベント) では own のまま
    private pickAt({ clientX, clientY }: MouseEvent, own: string): string {
        const line = this.drawnRoutes.lines.get(own) ?? this.drawnRoutes.joins.get(own);
        const { x, y } = this.clientSpace().point(clientX, clientY);
        const at = this.getTransform();
        const point: Point = [(x - at.x) / at.k, (y - at.y) / at.k];
        if (!line || !(distanceToLine(point, line.drawn) <= HIT_REACH + HIT_SLACK)) return own;
        return nearestLine(point, this.pressableLines(), HIT_REACH) ?? own;
    }

    // カーソルのある帯と、そこで選ばれる線を替える。帯の名前の表示も、選ばれる線のものにする
    private hoverEdge(hit: { element: SVGElement; key: string } | null, edge: string | null): void {
        this.hoveredHit = hit?.key ?? null;
        const title = edge === null ? null : hit?.element.querySelector('title');
        const text = edge === null ? '' : this.titleOfKey(edge);
        if (title && title.textContent !== text) title.textContent = text;
        if (this.hoveredEdge === edge) return;
        this.hoveredEdge = edge;
        this.applyHighlight(true);
    }

    // 線を押す帯 (と集約点の丸) の、重ねたときの太さと押したときの選択。pick は、その場所で選ぶ線
    private listenEdgePress(hit: SVGElement, key: string, pick: (event: MouseEvent) => string): void {
        const follow = (event: PointerEvent): void => this.hoverEdge({ element: hit, key }, pick(event));
        hit.addEventListener('pointerenter', follow);
        hit.addEventListener('pointermove', follow);
        hit.addEventListener('pointerleave', () => {
            const title = hit.querySelector('title');
            if (title) title.textContent = this.titleOfKey(key);
            if (this.hoveredHit === key) this.hoverEdge(null, null);
        });
        // 図をドラッグして動かしたときに、離した場所の線を選んでしまわないようにする。GUI 編集では選択を変えず、押したことだけを知らせる
        // 選ぶ線は押した場所で決める。click の場所は整数に丸められていて、乗せたときに太くした線と違う線になることがある
        let down: { x: number; y: number; picked: string } | null = null;
        hit.addEventListener('pointerdown', (event) => (down = { x: event.clientX, y: event.clientY, picked: pick(event) }));
        hit.addEventListener('click', (event) => {
            const moved = movedFrom(down, event);
            const picked = down?.picked ?? pick(event);
            down = null;
            if (moved) return;
            if (this.options.interaction !== 'edit') this.applySelectEdge(this.selectedEdge === picked ? null : picked, true);
            const current = this.find(picked);
            if (current) this.hooks.onEdgeClick?.(current, event);
        });
    }

    // 線を選ぶと、その線と、前後につながる線だけを残す。
    // 前 = その線の出発点に入ってくる線、後 = その線の行き先から出ていく線
    selectEdge(key: string | null): void {
        this.applySelectEdge(key, false);
    }

    private applySelectEdge(key: string | null, byUser: boolean): void {
        if (key === this.selectedEdge) return;
        const previous = this.edgeChoice;
        if (this.hooks.beforeSelectEdge?.(this.find(key) ?? null, byUser) === false) return;
        // 図にない線は選べない (選択を解いたことになる)。取りやめを聞いた受け口が図を変えることがあるので、聞いたあとに見る
        const edge = this.find(key) ?? null;
        const chosen = edge ? key : null;
        // 聞いている間に、もうその選択になった。替えた操作が知らせている
        if (this.edgeChoice !== previous && chosen === this.selectedEdge) return;
        this.edgeChoice = { key: chosen };
        // 線とグループの強調は同時にかけない。あとから選んだほうだけを残し、外れたほうも解除として知らせる
        const clearedGroup: GroupChoice | null = key !== null && this.selectedGroup !== null ? { ids: [] } : null;
        if (clearedGroup) this.groupChoice = clearedGroup;
        this.applyHighlight();
        this.hooks.onSelectEdge?.(edge, byUser);
        if (clearedGroup && this.groupChoice === clearedGroup) this.hooks.onSelectGroup?.(null, byUser);
    }

    private get selectedEdge(): string | null {
        return this.edgeChoice.key;
    }

    // 選んでいるグループの代表
    private get selectedGroup(): string | null {
        return this.groupChoice.ids[0] ?? null;
    }

    // 線のキーの PlacedEdge。集約のキーは、まとめた線の最初の線に解く
    private find(key: string | null): PlacedEdge | undefined {
        if (key === null) return undefined;
        const aggregate = this.aggregateByKey(key);
        if (aggregate) {
            const first = aggregate.edges[0];
            return first === undefined ? undefined : this.edges[first];
        }
        return this.edges.find((placed) => this.edgeKey(placed) === key);
    }

    // 強調の起点にする線のキーの組と線。集約の 1 本はまとめた線の全部と 1 本、集約に入る線はその線と 1 本、ほかはその線だけ
    private anchorOf(key: string | null): { keys: Set<string>; edges: PlacedEdge[] } | undefined {
        const aggregate = this.aggregateByKey(key);
        if (aggregate) {
            const edges = aggregate.edges.flatMap((index) => this.edges[index] ?? []);
            return edges.length === 0 ? undefined : { keys: new Set([aggregate.key, ...edges.map(this.edgeKey)]), edges };
        }
        const placed = this.find(key);
        if (!placed) return undefined;
        const into = this.aggregateOfEdge(placed);
        return { keys: new Set([this.edgeKey(placed), ...(into ? [into.key] : [])]), edges: [placed] };
    }

    // 今の文書でそのグループに属するノードがあるか
    private hasGroupMembers(id: string): boolean {
        for (const ids of this.model?.groupsOf.values() ?? []) if (ids.includes(id)) return true;
        return false;
    }

    // 代表 (先頭) に属するノードが今の文書にあれば、ids のうち属するノードのあるもの。代表になければ空
    private membersOnly([first, ...rest]: readonly string[]): string[] {
        return first !== undefined && this.hasGroupMembers(first) ? [first, ...rest.filter((id) => this.hasGroupMembers(id))] : [];
    }

    // どれかのグループに属するノードと、そこに出入りする線、その線の反対側のノードに印を付ける。
    // どのグループにも属するノードがないときは、何も印を付けずに false を返す
    private markGroups(groups: readonly string[]): boolean {
        const members = new Set<number>();
        for (const [nodeId, ids] of this.model?.groupsOf ?? []) if (ids.some((id) => groups.includes(id))) members.add(nodeId);
        if (members.size === 0) return false;
        for (const nodeId of members) this.nodeLevels.set(nodeId, 1);
        for (const placed of this.edges) {
            const { source, target } = placed.edge;
            const inside = members.has(source) || members.has(target);
            this.edgeLevels.set(this.edgeKey(placed), inside ? 1 : 0);
            if (!inside) continue;
            this.nodeLevels.set(source, 1);
            this.nodeLevels.set(target, 1);
        }
        return true;
    }

    // 選んだグループの枠の中のノードと、そこに出入りする線、その線の反対側のノードを残す
    selectGroup(id: string | null): void {
        this.applySelectGroup(id, false);
    }

    // 複数のグループをまとめて強調する (選んだどれかのグループにつながるものを残す)。先頭を代表 (selectGroup の選択) にし、
    // 受け口 (beforeSelectGroup、onSelectGroup) は代表が変わるときだけ代表の id で呼ぶ。[] は selectGroup(null)、1 つは selectGroup(id) と同じ
    selectGroups(ids: readonly string[]): void {
        this.applySelectGroups(ids, false);
    }

    private applySelectGroup(id: string | null, byUser: boolean): void {
        this.applySelectGroups(id === null ? [] : [id], byUser);
    }

    private applySelectGroups(ids: readonly string[], byUser: boolean): void {
        const wanted = [...new Set(ids)];
        const id = wanted[0] ?? null;
        if (id === this.selectedGroup) {
            const { ids: current } = this.groupChoice;
            if (wanted.length === current.length && wanted.every((item, index) => item === current[index])) return;
            this.groupChoice = { ids: this.membersOnly(wanted) };
            this.applyHighlight();
            return;
        }
        const previous = this.groupChoice;
        if (this.hooks.beforeSelectGroup?.(id, byUser) === false) return;
        // 聞いている間に、もうその代表になった。替えた操作が知らせているので、一緒に強調するものだけをそろえる
        if (this.groupChoice !== previous && id === this.selectedGroup) return this.applySelectGroups(ids, byUser);
        this.groupChoice = { ids: this.membersOnly(wanted) };
        const clearedEdge: EdgeChoice | null = id !== null && this.selectedEdge !== null ? { key: null } : null;
        if (clearedEdge) this.edgeChoice = clearedEdge;
        this.applyHighlight();
        this.hooks.onSelectGroup?.(id, byUser);
        if (clearedEdge && this.edgeChoice === clearedEdge) this.hooks.onSelectEdge?.(null, byUser);
    }

    // 検索が図を薄くしているか。その間は、選んだ線とグループを覚えたままにして、薄さと太さは検索の決まりで付ける
    private get searchDims(): boolean {
        return this.searchMarks?.dim === true;
    }

    // onlyHover は、前に付けたときから、重ねている線だけが変わったとき
    private applyHighlight(onlyHover = false): void {
        const selected = this.find(this.selectedEdge);
        this.nodeLevels.clear();
        this.edgeLevels.clear();
        const searching = this.searchDims;
        const picked = searching ? undefined : selected;
        const grouped = !searching && this.selectedGroup !== null;
        if (grouped) this.markGroups(this.groupChoice.ids);
        // 選んでいるときはその線、選んでいないときは重ねている線を、つながりの起点にする。
        // 重ねているだけのときはほかを薄くせず、太さだけを付けるので、押したときの形が先に見える
        const anchor = picked ? this.anchorOf(this.selectedEdge) : searching || (this.selectedEdge === null && this.selectedGroup === null) ? this.anchorOf(this.hoveredEdge) : undefined;
        const hoveredKeys = this.anchorOf(this.hoveredEdge)?.keys ?? new Set<string>();
        // 薄くするのは、線かグループを選んでいるときだけ。重ねているだけでほかを薄くすると、動かすたびに図が明滅する
        const dim = picked !== undefined || grouped;
        // 検索の間は、カーソルを重ねた線だけを濃くする
        const searchShade = (hovered: boolean): string => (hovered ? '1' : SEARCH_SHADE);
        // 線を太くするのは、線を起点にしたときだけ。グループは範囲が広いので、薄くするだけにする
        this.thicken = anchor !== undefined;
        if (anchor) {
            // 木の線も前後に含める。ノードへ入ってくる線は、その枝が分かれたところから来る線になる
            const touches = (placed: PlacedEdge): boolean => anchor.edges.some(({ edge }) => placed.edge.target === edge.source || placed.edge.source === edge.target);
            for (const placed of this.edges) {
                const key = this.edgeKey(placed);
                const level = anchor.keys.has(key) ? 2 : touches(placed) ? 1 : 0;
                this.edgeLevels.set(key, level);
                // 線に届くまでの線、ノードの下線、出ていく線は 1 本につながって見えるので、ノードの側も同じ強さにする
                if (level === 0) continue;
                for (const id of [placed.edge.source, placed.edge.target]) {
                    this.nodeLevels.set(id, Math.max(this.nodeLevels.get(id) ?? 0, level));
                }
            }
            // 集約の 1 本は、起点に入るとき 2、行き先から起点の線が出るとき 1
            for (const aggregate of this.aggregates) {
                const level = anchor.keys.has(aggregate.key) ? 2 : anchor.edges.some(({ edge }) => edge.source === aggregate.target) ? 1 : 0;
                this.edgeLevels.set(aggregate.key, level);
                if (level > 0) this.nodeLevels.set(aggregate.target, Math.max(this.nodeLevels.get(aggregate.target) ?? 0, level));
            }
        }

        for (const placed of this.edges) {
            const key = this.edgeKey(placed);
            const level = this.edgeLevels.get(key);
            const isTree = placed.edge.kind === 'tree';
            // 木の線の太さは深さで決まっているので、強調のときだけ下限を上げる
            const base = this.plainWidthOf(placed);
            const hovered = hoveredKeys.has(key);
            const strong = level === 1 || level === 2;
            // グループを選んだときは、線の太さは変えずに、ほかを薄くするだけにする
            const bold = this.thicken && (strong || hovered);
            const width = bold ? Math.max(HIGHLIGHT_WIDTH, base) : base;
            const elements = this.edgeElements.get(key);
            if (!elements) continue;
            const { path, casing, badge } = elements;
            // 残した線は、選んだ線も前後の線も同じ濃さにする。1 本につながって見えるものの途中で濃さが変わらないようにするため。
            // 選んでいないときの木の線は、図の骨組みなので関係の線ほど薄くしない。
            // 薄くした線にカーソルを重ねたときは、太さだけでは分からないので少し濃くする
            const dimmed = hovered && this.thicken ? '0.45' : isTree ? '0.3' : '0.1';
            path.style.opacity = searching ? searchShade(hovered) : !dim ? '' : strong ? '1' : dimmed;
            path.style.strokeWidth = bold ? String(width) : isTree ? String(base) : '';
            this.drawnDiff?.lines.widen(key, bold ? width : null);
            // 薄くした線の縁取りは、残した線を消してしまうので出さない
            if (casing) {
                casing.style.opacity = (searching || (dim && !strong)) && !hovered ? '0' : '';
                casing.style.strokeWidth = bold ? String(width + 3.5) : '';
            }
            if (badge) badge.style.opacity = path.style.opacity;
        }
        // 集約の 1 本と丸は関係の線と同じ強調にする (丸は線と同じ濃さ)
        for (const [key, { path, casing, point }] of this.aggregateElements) {
            const level = this.edgeLevels.get(key);
            const hovered = hoveredKeys.has(key);
            const strong = level === 1 || level === 2;
            const bold = this.thicken && (strong || hovered);
            path.style.opacity = searching ? searchShade(hovered) : !dim ? '' : strong ? '1' : hovered && this.thicken ? '0.45' : '0.1';
            path.style.strokeWidth = bold ? String(HIGHLIGHT_WIDTH) : '';
            this.drawnDiff?.lines.widen(key, bold ? HIGHLIGHT_WIDTH : null);
            casing.style.opacity = (searching || (dim && !strong)) && !hovered ? '0' : '';
            casing.style.strokeWidth = bold ? String(HIGHLIGHT_WIDTH + 3.5) : '';
            point.style.opacity = path.style.opacity;
            point.setAttribute('r', String(bold ? AGGREGATE_POINT_RADIUS + 1 : AGGREGATE_POINT_RADIUS));
        }
        this.dimsLines = dim || searching;
        this.refreshShares(onlyHover);
        this.applyNodeHighlight();
        this.applyFrameHighlight();
        // 線を選んでいる間は図の要素にも示す。code の地をより透かして、強調した線を地の下でもたどれるようにするため (CSS が見る)。
        // グループを選んだときは線を強調せず薄くするだけなので含めない。
        // 図を置いた要素の属性の変化でもアプリのコードが動くので最後に書き、そこで強調が付け直されていたら続けない
        const turn = ++this.highlights;
        this.host.setAttribute('data-edge-selected', picked !== undefined ? '' : null);
        if (this.highlights !== turn) return;
        // 差分の印は、選択と検索の強調と、今離すと消える線に譲る。足した線は、強調の付く図の線のほうを見せる
        this.host.setAttribute('data-diff-yield', this.drawnDiff !== null && (dim || searching || this.lineLooks.size > 0) ? '' : null);
    }

    // 選んだグループ以外の枠を薄くする。枠は描き直しのたびに作り直すので、選択が変わったときにも付け直す。
    // 選んだグループに内包されている (メンバーがすべて選んだグループのどれかにも属している) 枠は、中身と一緒に残す。
    // 検索の間は、どの枠も薄くしない
    private applyFrameHighlight(): void {
        const selected = this.searchDims ? [] : this.groupChoice.ids;
        const nested = (id: string): boolean => {
            let members = 0;
            for (const ids of this.model?.groupsOf.values() ?? []) {
                if (!ids.includes(id)) continue;
                if (selected.length > 0 && !ids.some((group) => selected.includes(group))) return false;
                members++;
            }
            return members > 0;
        };
        for (const element of this.frameLayer.querySelectorAll<SVGElement>('[data-group]')) {
            const id = element.dataset.group ?? '';
            element.style.opacity = selected.length === 0 || selected.includes(id) || nested(id) ? '' : '0.35';
        }
    }

    // 押した枠の要素 (枠か、枠のラベルの文字かロゴ) が、描いた順でそのグループの何番目の枠か。描いた枠の控えにない要素は 0
    private frameIndexOf(element: Element): number {
        const at = this.drawnFrames.findIndex((frame) => frame.outline === element || frame.label.some((part) => part === element));
        const pressed = this.drawnFrames[at];
        if (!pressed) return 0;
        return this.drawnFrames.slice(0, at).filter((frame) => frame.id === pressed.id).length;
    }

    // ノードの側の見た目。下線と開閉の円は、線と 1 本につながって見えるので、線と同じ太さと濃さにする。
    // カーソルを重ねている線でも同じで、その両端の下線と円を太くする
    private applyNodeHighlight(): void {
        const matched = this.searchDims ? this.searchMarks?.nodes : undefined;
        const dim = !matched && (this.selectedEdge !== null || this.selectedGroup !== null);
        const hovered = this.thicken ? this.anchorOf(this.hoveredEdge) : undefined;
        const touched = new Set(hovered ? hovered.edges.flatMap(({ edge }) => [edge.source, edge.target]) : []);
        // 強調から外れたノードは data-faded でも示す。薄く表示のノードの色と部品の薄さを、この opacity と重ねないため (CSS が見る)
        for (const [id, element] of this.elements) {
            const faded = matched ? !matched.has(id) && !this.selection.has(id) : dim && !this.nodeLevels.has(id);
            element.style.opacity = faded ? '0.35' : '';
            element.toggleAttribute('data-faded', faded);
        }
        const bold = (id: number): boolean => this.thicken && (this.nodeLevels.has(id) || touched.has(id));
        // 薄く表示するタスクの下線と円は、強調から外れたときと同じ濃さにする
        const shade = (id: number): string => {
            const node = this.nodes[id - 1];
            if (!dim) return node && this.isDimmed(node) && !(this.diff.shown && this.diff.nodeOf(id)) ? '0.3' : '';
            return this.nodeLevels.has(id) ? '1' : touched.has(id) ? '0.45' : '0.3';
        };
        for (const underline of this.edgeLayer.querySelectorAll<SVGLineElement>('.mdag-underline')) {
            const id = Number(underline.dataset.id);
            const base = LAYOUT_DEFAULTS.lineWidth(this.nodes[id - 1]?.depth ?? 1);
            underline.style.strokeWidth = String(bold(id) ? Math.max(HIGHLIGHT_WIDTH, base) : base);
            underline.style.opacity = matched ? SEARCH_SHADE : shade(id);
            if (this.drawnDiff !== null) underline.toggleAttribute('data-selected', this.selection.has(id));
        }
        for (const circle of this.controlLayer.querySelectorAll<SVGCircleElement>('circle')) {
            const id = Number(circle.dataset.id);
            circle.style.strokeWidth = bold(id) ? String(HIGHLIGHT_WIDTH) : '';
            circle.style.opacity = shade(id);
            if (this.drawnDiff !== null) circle.toggleAttribute('data-selected', this.selection.has(id));
        }
        for (const layer of [this.drawnDiff?.pulses, this.drawnDiff?.copies]) layer?.followShade();
    }

    // countedParents は、差分の件数を箱の終わりに出している、閉じた枝の親
    private syncControls(graph: VisibleGraph, countedParents: ReadonlySet<number>): void {
        this.controlLayer.innerHTML = '';
        for (const node of graph.nodes) {
            const hidden = (this.childrenOf.get(node.id) ?? []).length;
            if (hidden === 0) continue;
            const circle = svgElement('circle', 'mdag-fold');
            circle.dataset.id = String(node.id);
            const mark = countedParents.has(node.id) ? 'closed' : this.diffStatusOf(node.id);
            if (mark !== undefined) circle.dataset.diff = mark;
            circle.setAttribute('r', String(FOLD_RADIUS));
            circle.style.stroke = this.colorOf.get(node.id) ?? '';
            if (this.folded.has(node.id)) circle.style.fill = this.colorOf.get(node.id) ?? '';
            for (const type of ['mousedown', 'touchstart', 'dblclick']) circle.addEventListener(type, stop);
            circle.addEventListener('click', () => {
                const closing = !this.folded.has(node.id);
                const outline = this.nodes[node.id - 1];
                if (outline && this.hooks.beforeFold?.(outline, closing) === false) return;
                const next = new Set(this.folded);
                if (closing) next.add(node.id);
                else next.delete(node.id);
                this.folded = next;
                this.commitFold(true, this.options.animate);
            });
            this.controlLayer.append(circle);
        }
    }

    private animateToTargets(animate: boolean): void {
        cancelAnimationFrame(this.animation);
        this.pushing.cancel();
        const from = new Map<number, Rect>();
        this.entering = new Set([...this.targets.keys()].filter((id) => !this.displayed.has(id)));
        for (const [id, target] of this.targets) {
            const current = this.displayed.get(id);
            if (current) {
                from.set(id, current);
                continue;
            }
            // 新しく現れるノードは、配置上の親の今の位置から出てくる。左から右の範囲では親の右端で、線をつなぐ高さが親と同じになる所、
            // 上から下の範囲では、起点の矩形の中心が、下線の中央の下に下げた丸の下の端 (丸のない親は下線の中央) に来る所
            const parent = this.layoutParents.get(id);
            const origin = parent === undefined ? undefined : (this.displayed.get(parent) ?? this.targets.get(parent));
            if (origin && parent !== undefined && this.nodeDirections.get(parent) === 'TB') {
                from.set(id, { ...target, x: centerX(origin) - target.width / 2, y: this.exitY(parent, origin) - target.height / 2 });
                continue;
            }
            const height = origin && parent !== undefined ? this.joinHeightOf(parent, origin) : 0;
            from.set(id, origin ? { ...target, x: rectRight(origin), y: height - (this.joinHeightOf(id, target) - target.y) } : target);
        }
        const started = performance.now();
        const isOver = this.watchDocument();
        const step = (now: number): void => {
            const t = animate ? Math.min(1, (now - started) / DURATION) : 1;
            const eased = ease(t);
            // 着いたら、計算の誤差の残らない行き先の値にする
            const rects = new Map<number, Rect>(this.targets);
            if (t < 1) {
                for (const [id, target] of this.targets) {
                    const start = from.get(id) ?? target;
                    rects.set(id, {
                        x: lerp(start.x, target.x, eased),
                        y: lerp(start.y, target.y, eased),
                        width: lerp(start.width, target.width, eased),
                        height: lerp(start.height, target.height, eased),
                    });
                }
            }
            this.displayed = rects;
            try {
                this.draw(rects, t === 1);
            } catch (error) {
                // 重ねた要素を置き直した所のアプリのコードが投げた。次のこまは来ないので、動きの途中のままにしない
                if (!isOver()) this.animation = 0;
                throw error;
            }
            // 重ねた要素を置き直した所で、アプリのコードが図を片付けたか、文書を替えた
            if (isOver()) return;
            this.animation = t < 1 ? requestAnimationFrame(step) : 0;
            if (t === 1) this.showWaitingPush();
        };
        step(started);
    }

    // 開閉の丸の中心。左から右の範囲は下線の右端 (詳細を開いたノードは題の高さ)、上から下の範囲は下線の中央の下 (半径の FOLD_HANG 倍下げる)
    private foldCenterOf(id: number, rect: Rect): Point {
        if (this.nodeDirections.get(id) === 'TB') return [centerX(rect), foldCenterY(rect)];
        return [rectRight(rect), this.joinHeightOf(id, rect)];
    }

    // 線 (残像へ入る線も) が、横に出るノードと、下へ出るノード
    private exitSides(): { sideways: ReadonlySet<number>; down: ReadonlySet<number> } {
        const [sideways, down] = [new Set<number>(), new Set<number>()];
        for (const placed of [...this.edges, ...this.ghostEdges]) {
            const key = this.edgeKey(placed);
            const [axis] = axesOf((this.routes.lines.get(key) ?? this.routes.ghosts.get(key))?.points ?? []);
            if (axis) (axis === 'y' ? sideways : down).add(placed.edge.source);
        }
        return { sideways, down };
    }

    // ノードの下線の、左の端、右の端、高さ。詳細を開いて横から線をつなぐノードは箱の下に引かず、題の右から、右へ出る線か丸まで
    // 題の高さに引く (何も出なければ引かない)。下へも線が出るなら、その線をつなぐために箱の下にも引く
    private underlinesOf(id: number, rect: Rect, { sideways, down }: ReturnType<MarkdagView['exitSides']>): UnderlineEnds[] {
        const below: UnderlineEnds = [rect.x, rectRight(rect), rectBottom(rect)];
        if (!this.joinsAtTitle(id)) return [below];
        const start = rect.x + paddingX + (this.titles.get(id)?.right ?? rect.width) + TITLE_GAP;
        const reaches = (sideways.has(id) || (this.folded.has(id) && this.hasFold(id))) && start < rectRight(rect);
        return [...(reaches ? [[start, rectRight(rect), this.titleMiddleOf(id, rect)] as UnderlineEnds] : []), ...(down.has(id) ? [below] : [])];
    }

    // 下線を、このコマの矩形に合わせる。動きの間は、前のコマの要素の端を動かす。要素を作り直したら true
    private drawUnderlines(rects: Map<number, Rect>, settled: boolean): boolean {
        const exits = (this.exits ??= this.exitSides());
        const wanted: Array<{ id: number; ends: UnderlineEnds }> = [];
        for (const [id, rect] of rects) {
            if (this.nodes[id - 1] && rect.width !== 0) for (const ends of this.underlinesOf(id, rect, exits)) wanted.push({ id, ends });
        }
        const { underlines } = this;
        if (!settled && wanted.length === underlines?.length && wanted.every(({ id }, index) => underlines[index]?.id === id)) {
            wanted.forEach(({ ends }, index) => {
                const underline = underlines[index];
                if (!underline) return;
                UNDERLINE_SIDES.forEach((names, side) => {
                    if (underline.ends[side] !== ends[side]) for (const name of names) underline.element.setAttribute(name, String(ends[side]));
                });
                underline.ends = ends;
            });
            return false;
        }
        for (const element of this.edgeLayer.querySelectorAll('.mdag-underline')) element.remove();
        this.underlines = wanted.map(({ id, ends }) => {
            const element = svgElement('line', 'mdag-underline');
            element.dataset.id = String(id);
            UNDERLINE_SIDES.forEach((names, side) => names.forEach((name) => element.setAttribute(name, String(ends[side]))));
            const mark = this.diffStatusOf(id);
            if (mark !== undefined) element.dataset.diff = mark;
            element.style.stroke = this.colorOf.get(id) ?? '';
            element.style.strokeWidth = String(LAYOUT_DEFAULTS.lineWidth(this.nodes[id - 1]?.depth ?? 1));
            this.edgeLayer.prepend(element);
            return { id, element, ends };
        });
        return true;
    }

    // ×N の文字の大きさ。top は文字の基準の線から上の辺まで。横は字の送り幅、縦は書体の高さで、縁取りを含まない。
    // 図の拡大縮小が掛からない所に置いた文字で測る。図の層の文字の getBBox は、描いたときの倍率に合わせて丸めた高さを
    // 答えるブラウザ (WebKit) や、左右に余白を足すブラウザ (Firefox) があり、置き場がブラウザと倍率で変わるため
    private badgeSizeOf(badge: SVGTextElement): Size & { top: number } {
        const text = badge.textContent ?? '';
        const known = this.badgeSizes.get(text);
        if (known) return known;
        const ruler = (this.badgeRuler ??= this.createBadgeRuler());
        if (this.badgeSizes.size === 0) ruler.style.font = getComputedStyle(badge).font;
        ruler.textContent = text;
        const { y, height } = ruler.getBBox();
        const size = { top: y, width: ruler.getComputedTextLength(), height };
        this.badgeSizes.set(text, size);
        ruler.textContent = '';
        return size;
    }

    private createBadgeRuler(): SVGTextElement {
        const layer = svgElement('svg', 'mdag-badge-ruler');
        layer.setAttribute('aria-hidden', 'true');
        const text = svgElement('text', '');
        layer.append(text);
        this.viewport.append(layer);
        return text;
    }

    // 開閉の丸が占める矩形 (太くした線を含む)
    private foldReaches(rects: Map<number, Rect>): Rect[] {
        return [...this.controlLayer.querySelectorAll<SVGCircleElement>('circle')].flatMap((circle) => {
            const id = Number(circle.dataset.id);
            const rect = rects.get(id);
            if (!rect) return [];
            const [cx, cy] = this.foldCenterOf(id, rect);
            return [{ x: cx - FOLD_EXTENT, y: cy - FOLD_EXTENT, width: FOLD_EXTENT * 2, height: FOLD_EXTENT * 2 }];
        });
    }

    // ×N の置き場を、動き終えたあとの配置で 1 回だけ決める。動きの間は、同じ場所を線や丸と一緒に動かす。
    // 合流の元の項目の ×N は、丸のそばに空きがあればそこに置くので、ほかの線の ×N より先に決める
    private placeBadges(settled: DrawnRoutes): Map<string, PlacedBadge> {
        this.badgeSizes.clear();
        const found = new Map<string, PlacedBadge>();
        const items = this.edges.flatMap((placed) => {
            const key = this.edgeKey(placed);
            const badge = this.edgeElements.get(key)?.badge;
            const line = settled.lines.get(key);
            return badge && line ? [{ key, placed, line, badge }] : [];
        });
        if (items.length === 0) return found;
        const edges = items.map(({ placed }) => placed);
        const counted = items.map((item) => ({ ...item, fold: this.badgeFoldOf(item.placed, item.line, edges) }));

        const outlines = this.frames.flatMap((frame) => {
            const outline = this.outlineOf(frame, this.targets);
            return outline ? [{ frame, outline }] : [];
        });
        const texts = [...[...this.targets.values()].filter(hasArea), ...outlines.map(({ frame, outline }) => this.labelRectOf(frame, outline)), ...this.foldReaches(this.targets)];
        const drawn = [settled.lines, settled.ghosts, settled.joins].flatMap((group) => [...group.values()]);
        const arrows = drawn.flatMap(({ route, drawn: shape }) => (route.role === 'relation' || route.role === 'out' ? (arrowOf(shape) ?? []) : []));
        const taken: Rect[] = [];
        for (const { key, line, badge, fold } of [...counted.filter((item) => item.fold), ...counted.filter((item) => !item.fold)]) {
            const size = this.badgeSizeOf(badge);
            const around: BadgeAround = { own: line.drawn, texts, lines: drawn.filter((other) => other !== line).map((other) => other.drawn), frames: outlines.map(({ outline }) => outline), taken, arrows };
            const beside = fold ? lightestOf(besideFold(fold, size), around) : null;
            // 行き先の手前で、違う所から来た線とも同じ所を通ることがあるので、全部の線と比べる
            const strands = drawn.filter((other) => meets(other.drawn.box, line.drawn.box)).map((other) => ({ key: other.route.key, drawn: other.drawn }));
            const spot = beside?.weight === 0 ? null : placeBadge({ ...around, alone: aloneOf(key, strands), size });
            const box = spot && { x: spot.x, y: spot.y, width: size.width, height: size.height };
            if (fold && beside && (!box || beside.weight <= weightAt(box, around))) {
                found.set(key, { fold: fold.id, dx: beside.box.x - fold.center[0], dy: beside.box.y - fold.center[1] });
                taken.push(beside.box);
            } else if (spot && box) {
                found.set(key, spot);
                taken.push(box);
            }
        }
        return found;
    }

    // 決めた置き場の、この矩形の組での左上
    private badgeCornerOf(place: PlacedBadge, line: DrawnRoute, size: Size, rects: Map<number, Rect>): Point | null {
        if (!('fold' in place)) return badgeAt(line.route.points, place, size);
        const rect = rects.get(place.fold);
        if (!rect) return null;
        const [x, y] = this.foldCenterOf(place.fold, rect);
        return [x + place.dx, y + place.dy];
    }

    // ×N を自分の丸のそばに置く線 (閉じた合流の元の項目からの線) の、丸の場所と、先に試す側。ほかの線では undefined。
    // 閉じた元の項目が並ぶときは、ほかの元の項目と反対の側から。左から右の図では、線が下へ曲がって集約点へ行く項目は線の上、
    // 上へ曲がって行く項目は線の下。まっすぐ集約点へ行く項目は、ほかの元の項目のいる側で決める
    private badgeFoldOf(placed: PlacedEdge, { route }: DrawnRoute, mates: readonly PlacedEdge[]): (FoldSide & { id: number }) | undefined {
        const { kind, source: id } = placed.edge;
        const rect = this.targets.get(id);
        const isGathered = ({ edge }: PlacedEdge): boolean => edge.kind === 'join' && this.folded.has(edge.source) && this.hasFold(edge.source);
        // 同じ項目が ×N の付く合流にいくつも入っていれば、丸のそばでは、どの線の数か分からない
        if (kind !== 'join' || !rect || !isGathered(placed) || mates.filter(({ edge }) => edge.kind === 'join' && edge.source === id).length > 1) return undefined;
        const center = this.foldCenterOf(id, rect);
        const direction = this.directionOf(id);
        // 元の項目が並ぶ向き
        const across = direction === 'TB' ? 0 : 1;
        const aggregate = this.aggregateOfEdge(placed);
        const others = mates.flatMap((mate) => {
            const { source } = mate.edge;
            const other = source !== id && aggregate && this.aggregateOfEdge(mate) === aggregate && isGathered(mate) ? this.targets.get(source) : undefined;
            return other ? [this.foldCenterOf(source, other)[across] - center[across]] : [];
        });
        const toHub = aggregate ? (route.points.at(-1) ?? center)[across] - center[across] : 0;
        const toOthers = others.reduce((sum, other) => sum + other, 0);
        const lean = Math.abs(toHub) > TEXT_INSET ? toHub : toOthers;
        const isAlone = others.length === 0;
        const side = lean > 0 || (direction !== 'TB' && (isAlone || lean === 0)) ? -1 : 1;
        const [axis] = axesOf(route.points);
        const isOnLine = axis !== undefined && (axis === 'x') === (direction === 'TB');
        return { id, center, reach: FOLD_EXTENT, bottom: rectBottom(rect), direction, isOnLine, side };
    }

    // 線の要素に形を書く。書いてある形と同じなら何もしない
    private writeShape(elements: EdgeElements | AggregateElements, drawn: Drawn | undefined): void {
        if (drawn && elements.drawn === drawn) return;
        elements.drawn = drawn;
        for (const element of [elements.casing, elements.path, elements.hit]) element?.setAttribute('d', drawn?.d ?? '');
    }

    private draw(rects: Map<number, Rect>, settled: boolean): void {
        for (const [id, rect] of rects) {
            const element = this.elements.get(id) ?? this.ghosts?.elementOf(id);
            if (element) element.style.transform = `translate(${rect.x + paddingX}px, ${rect.y}px)`;
        }

        const isRemade = this.drawUnderlines(rects, settled);
        const before = this.drawnRoutes;
        const settledRoutes = (this.settledRoutes ??= drawRoutes(this.routes));
        const { lines, ghosts, joins, extras } = (this.drawnRoutes = settled ? settledRoutes : drawRoutes(this.routesAt(rects), settledRoutes));
        const badgePlaces = (this.badgePlaces ??= this.placeBadges(settledRoutes));
        for (const placed of this.edges) {
            const key = this.edgeKey(placed);
            const elements = this.edgeElements.get(key);
            if (!elements) continue;
            const line = lines.get(key);
            const { badge } = elements;
            // 始点と行き先が同じ線など、道筋のない線は描かない
            this.writeShape(elements, line?.drawn);
            if (!badge) continue;
            const place = badgePlaces.get(key);
            if (!line || !place) continue;
            const size = this.badgeSizeOf(badge);
            const corner = this.badgeCornerOf(place, line, size, rects);
            if (!corner) continue;
            badge.setAttribute('x', String(corner[0] + size.width / 2));
            badge.setAttribute('y', String(corner[1] - size.top));
        }
        for (const { key } of this.aggregates) {
            const elements = this.aggregateElements.get(key);
            if (!elements) continue;
            const line = joins.get(key);
            const point = line?.route.points[0];
            this.writeShape(elements, line?.drawn);
            elements.point.style.display = point ? '' : 'none';
            if (!point) continue;
            elements.point.setAttribute('cx', String(point[0]));
            elements.point.setAttribute('cy', String(point[1]));
        }
        if (settled || isRemade || this.isShaded()) this.refreshShares();
        else this.followShares(before);

        this.drawnDiff?.lines.draw({
            shapeOf: (key) => {
                const line = lines.get(key) ?? ghosts.get(key) ?? joins.get(key) ?? extras.get(key);
                return line && { d: line.drawn.d, points: line.route.points, length: line.drawn.length };
            },
            directionOf: (id) => this.directionOf(id),
            boxOf: (id) => {
                const rect = rects.get(id);
                return rect ? boxWithin(rect) : null;
            },
        }, settled);
        this.showMotion(rects, settled);
        if (rects.size > 0) this.drawnDiff?.lineBlur.fit(boundsOf([...rects.values()]));

        // 開閉の丸は、ノードのいる範囲の向きで、左から右なら下線の右端、上から下なら下線の中央の下 (半径の FOLD_HANG 倍下げる)
        for (const circle of this.controlLayer.querySelectorAll<SVGCircleElement>('circle')) {
            const id = Number(circle.dataset.id);
            const rect = rects.get(id);
            if (!rect) continue;
            const [cx, cy] = this.foldCenterOf(id, rect);
            circle.setAttribute('cx', String(cx));
            circle.setAttribute('cy', String(cy));
        }

        this.positionPopover();
        // 作り直した下線に、選んでいる線に合わせた薄さを付け直す
        if (isRemade) this.applyNodeHighlight();
        this.drawFrames(rects);
        this.drawnDiff?.lines.showCounts((key) => this.edgeElements.get(key)?.badge);
        this.drawGround(rects);
        // 重ねた要素は、このコマで描いたノードと枠の位置に合わせる (1 コマ遅れない)
        this.placeOverlays();
    }

    // 地を、このコマで描いたノードの矩形と枠と線と、その外に出る文字 (looseTextRects) を囲む所に合わせる。描くものがなければ大きさを 0 にする。
    // 枠のラベルの大きさを読むので、枠を描いたあとに呼ぶ。
    // 地は図の層が描くものの範囲の内側に収め、範囲を広げない (余白を足して広げると、合成の層を使わずに描くときにパンで描き直す範囲が変わり、
    // 凡例の文字の一部の画素がわずかに変わるため)。このため文字の範囲は、決まった寸法を足さずに描いた要素から読む。
    // 描いた直後の svg の文字の大きさには、ほかの書体で描く字 (日本語や絵文字) の分がまだ入っていないことがある (Chromium で、図を作った
    // 最初の描画で見た)。文字を読んだときは次のコマでもう 1 度読み (again)、合わせ直す
    private drawGround(rects: Map<number, Rect>, again = false): void {
        cancelAnimationFrame(this.groundFrame);
        this.groundFrame = 0;
        const outlines = this.frames.flatMap((frame) => this.outlineOf(frame, rects) ?? []);
        const parts = [...rects.values(), ...outlines];
        const { style } = this.ground;
        if (parts.length === 0) {
            style.width = style.height = '0px';
            return;
        }
        const texts = this.looseTextRects(rects);
        const bounds = boundsOf([...parts, ...boxesOf(this.drawnRoutes), ...texts]);
        style.left = `${bounds.x}px`;
        style.top = `${bounds.y}px`;
        style.width = `${bounds.width}px`;
        style.height = `${bounds.height}px`;
        // 差分を出している間に掛かる縮小は、ほかの中身と同じく図の座標の原点から行う
        if (this.drawnDiff !== null) style.transformOrigin = `${-bounds.x}px ${-bounds.y}px`;
        if (texts.length > 0 && !again) this.groundFrame = requestAnimationFrame(() => this.drawGround(this.displayed, true));
    }

    // 図の層の中で、ノードの矩形と枠の外に出る文字の矩形 (図の座標): 枠のラベルとロゴ (枠の上の行)、線の束ねの数、ノード番号 (ノードの左の外)。
    // 外の合成の層の透明な所に文字を描かせないため、地はこれらも覆う。大きさのないもの (描いていないもの) は除く。
    // 矩形は画面の上の矩形 (getBoundingClientRect) を図の座標に戻して読む (svg の getBBox は、Firefox で絵文字の高さを低く答えた)。
    // 図の座標の原点と 1px は、図の層の左上に置いた 1px 四方の svg の層の矩形で読む (図の要素の祖先の拡大縮小も入る)
    private looseTextRects(rects: Map<number, Rect>): Rect[] {
        const texts: Element[] = [...this.drawnFrames.flatMap((frame) => frame.label), ...this.edgeLayer.querySelectorAll('text.mdag-edge-badge')];
        if (this.options.showIds) {
            for (const id of rects.keys()) {
                const badge = this.elements.get(id)?.querySelector(':scope > .mdag-id');
                if (badge) texts.push(badge);
            }
        }
        if (texts.length === 0) return [];
        const unit = this.frameLayer.getBoundingClientRect();
        if (unit.width <= 0 || unit.height <= 0) return [];
        return texts.flatMap((text) => {
            const { left, top, width, height } = text.getBoundingClientRect();
            return width > 0 && height > 0 ? [{ x: (left - unit.left) / unit.width, y: (top - unit.top) / unit.height, width: width / unit.width, height: height / unit.height }] : [];
        });
    }

    // 枠の層 (グループの枠とラベル) を描き直す。配置のたびと、枠のロゴの SVG が入ったときに呼ぶ
    private drawFrames(rects: Map<number, Rect>): void {
        const held = this.press?.held ?? null;
        for (const element of [...this.frameLayer.children]) if (element !== held) element.remove();
        // 押している枠の要素は、見えず、押せず、枠として数えられない形で残す (枠の層は、押せる印のある要素だけが押下を受ける)。
        // display: none にすると、押下の中で描き直したとき、Firefox は指の click を送らない
        if (held instanceof SVGElement && held.parentNode === this.frameLayer) {
            held.style.visibility = 'hidden';
            held.removeAttribute('class');
            held.removeAttribute('data-group');
        }
        this.drawnFrames = [];
        // 枠は最も下の層に置くので、重なったところではノードと線のクリックが優先される
        const clickable = this.framesPressable();
        const iconContext = this.iconContext();
        for (const frame of this.frames) {
            const outline = this.outlineOf(frame, rects);
            if (!outline) continue;
            const shape = svgElement('rect', 'mdag-frame');
            shape.setAttribute('x', String(outline.x));
            shape.setAttribute('y', String(outline.y));
            shape.setAttribute('width', String(outline.width));
            shape.setAttribute('height', String(outline.height));
            shape.setAttribute('rx', '6');
            const color = frame.group.color ?? '#888';
            const current = this.isSearchCurrent(frame);
            shape.toggleAttribute('data-search-current', current);
            // 今の一致の枠の線の色は、見た目の規則が決める
            if (!current) shape.style.stroke = color;
            shape.style.fill = color;
            const labelX = outline.x + (this.labelShiftOf(frame)?.dx ?? FRAME_LABEL_INSET);
            const parts = frameLabelParts(frame.group, labelX, outline.y - 4, color, iconContext);
            const label = svgElement('text', 'mdag-frame-label');
            label.setAttribute('x', String(parts.textX));
            label.setAttribute('y', String(outline.y - 4));
            label.style.fill = color;
            label.textContent = frame.group.label;
            const elements: SVGElement[] = [shape, label];
            if (parts.logo) {
                const logo = svgElement('svg', 'mdag-frame-icon');
                for (const [name, value] of Object.entries({ x: parts.logo.x, y: parts.logo.y, width: parts.logo.size, height: parts.logo.size })) logo.setAttribute(name, String(value));
                logo.dataset.icon = parts.logo.alias;
                logo.dataset.iconColor = parts.logo.color;
                if (parts.logo.paint !== null) logo.style.color = parts.logo.paint;
                logo.innerHTML = parts.logo.svg;
                elements.push(logo);
            }
            if (parts.emoji) {
                const emoji = svgElement('text', 'mdag-frame-icon');
                emoji.setAttribute('x', String(parts.emoji.x));
                emoji.setAttribute('y', String(parts.emoji.y));
                emoji.dataset.icon = parts.emoji.alias;
                emoji.dataset.iconKind = 'emoji';
                emoji.textContent = parts.emoji.text;
                elements.push(emoji);
            }
            if (clickable) for (const element of elements) element.dataset.group = frame.group.id;
            if (this.drawnDiff !== null && !this.drawnDiff.baseGroups.has(frame.group.id)) for (const element of elements) element.dataset.diff = 'added';
            this.frameLayer.append(...elements);
            const mark = this.searchMarks?.groups.get(frame.group.id);
            if (mark) this.paintFrameLabel(label, mark, current);
            this.drawnFrames.push({ id: frame.group.id, frame, outline: shape, label: elements.slice(1) });
        }
        // 残した要素は層の最後に置き、描いた枠の並びの番号を変えない。残した要素を動かすと click が来なくなるので、ほかの要素をその前へ移す
        if (held?.parentNode === this.frameLayer) held.before(...[...this.frameLayer.children].filter((element) => element !== held));
        this.applyFrameHighlight();
    }

    // 今の一致のグループの枠のうち、移る先のメンバーを含むものか
    private isSearchCurrent(frame: Frame): boolean {
        const current = this.searchMarks?.currentGroup;
        return current?.group === frame.group.id && frame.members.includes(current.member);
    }

    // 枠のラベルの一致した文字に色を付ける。svg の文字には文字の範囲の色付け (CSS の ::highlight) が効かないブラウザがあるので、
    // 文字の前に色の板を差し込み、一致した文字だけを tspan に分けて字の色を替える。板は枠を描いた控えに入れない (ラベルの矩形を変えない)。
    // 文字の番号は空白を詰めたあとの数え方なので、数が合わないときは例外を避けて文字だけを残す
    private paintFrameLabel(label: SVGTextElement, { text, ranges }: GroupMark, current: boolean): void {
        if (label.getNumberOfChars() !== text.length || ranges.some(({ end }) => end > text.length)) return;
        const parts: Array<string | SVGElement> = [];
        let done = 0;
        for (const { start, end } of ranges) {
            const letters = Array.from({ length: end - start }, (_, index) => label.getExtentOfChar(start + index)).filter(({ width }) => width > 0);
            if (letters.length === 0) continue;
            const { x, y, width, height } = boundsOf(letters);
            const plate = svgElement('rect', 'mdag-search-plate');
            for (const [name, value] of Object.entries({ x, y, width, height })) plate.setAttribute(name, String(value));
            const hit = svgElement('tspan', 'mdag-search-hit');
            hit.textContent = text.slice(start, end);
            for (const element of [plate, hit]) element.toggleAttribute('data-current', current);
            label.before(plate);
            parts.push(text.slice(done, start), hit);
            done = end;
        }
        label.replaceChildren(...parts, text.slice(done));
    }

    // 枠のラベルのずらし。同じグループの枠が 2 つ以上あることがあるので、メンバーでも見分ける
    private labelShiftOf(frame: Frame): LabelShift | undefined {
        return this.routes.labelShifts.find((shift) => this.isFrameAt(frame, shift));
    }

    // 道筋の計算が、グループの並びの番号とメンバーの 1 つで指す枠か
    private isFrameAt(frame: Frame, { group, member }: { group: number; member: number }): boolean {
        return this.model?.groups[group]?.id === frame.group.id && frame.members.includes(member);
    }

    // 枠のラベル (ロゴと文字) の幅と、縦の範囲 (文字の上の端と下の端、ロゴを含む)。文字は枠の層に仮に置いて測る
    private measureFrameLabel(group: GroupDef, x: number, baseline: number, iconContext: IconRenderContext | null): { width: number; top: number; bottom: number } {
        const parts = frameLabelParts(group, x, baseline, group.color ?? '#888', iconContext);
        const probe = svgElement('text', 'mdag-frame-label');
        probe.textContent = group.label;
        probe.setAttribute('x', String(parts.textX));
        probe.setAttribute('y', String(baseline));
        this.frameLayer.append(probe);
        const text = probe.getComputedTextLength();
        const box = probe.getBBox();
        probe.remove();
        const tops = [box.height > 0 ? box.y : baseline - LABEL_HEIGHT];
        const bottoms = [box.height > 0 ? box.y + box.height : baseline];
        if (parts.logo) {
            tops.push(parts.logo.y);
            bottoms.push(parts.logo.y + parts.logo.size);
        }
        return { width: parts.textX - x + text, top: Math.min(...tops), bottom: Math.max(...bottoms) };
    }
}
