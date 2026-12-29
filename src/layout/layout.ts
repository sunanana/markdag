// 配置の層の包み。見えているグラフとノードのサイズから座標を決める計算は Rust (wasm の layout_document) が行う:
// 射影、グループの枠のまとまり、枠の配置を 1 回の呼び出しで行う。1 つの矩形のまとまりにできる枠は箱として 1 回で置き、
// できない枠があるときだけ、その枠の余白を入れた配置を上限の回数まで繰り返して、入り込みの一番少ない回を採る。
// ここは境界の結果の配列の組を Map に戻す。描画とアニメーションの毎コマで使う boundsOf と、線の太さの式 (LAYOUT_DEFAULTS.lineWidth) は JS に写しを残す。
import type { Direction, GraphModel } from '../model/model';
import type { Frame } from '../view/frames';
import { callJson } from '../wasm/boundary';
import type { LayoutInput } from './input-types';
import { visibleGraphOf, type RawVisibleGraph, type VisibleEdge, type VisibleGraph } from './project';

export interface LayoutOptions {
    paddingX: number;
    spacingHorizontal: number;
    spacingVertical: number;
    // 上から下の親子の間隔。集約点を置く側に取る幅も、この値から決まる。書かなければ spacingHorizontal の半分
    spacingDepthDown?: number;
    lineWidth: (depth: number) => number;
    // 図全体の並べ方の向き (モデルの direction)。書いていない図では渡さない (境界の JSON に欄が出ず、左から右の配置のまま)
    direction?: Direction;
}

// 線の太さの式 base + scale / 2^depth の係数。Rust の配置にはこの値を渡し、描画では同じ式を JS で計算する
const LINE_WIDTH = { base: 1, scale: 3 };

// 配置の既定値。Rust の LAYOUT_DEFAULTS と同じ値。lineWidth は depth (ルートが 1) の線の太さで、
// Rust の計算とビットまで同じ値になるよう、2^depth で scale を割ってから base に足す
export const LAYOUT_DEFAULTS: LayoutOptions = {
    paddingX: 8,
    spacingHorizontal: 52,
    spacingVertical: 5,
    spacingDepthDown: 40,
    lineWidth: (depth) => LINE_WIDTH.base + LINE_WIDTH.scale / 2 ** depth,
};

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface PlacedEdge {
    edge: VisibleEdge;
    // 描く線の両端 (routing の、この線の点の最初と最後)。描かない線では、始点の矩形の右下の角と、行き先の矩形の左下の角
    source: [number, number];
    target: [number, number];
    // 配置上の親子を結ぶ線かどうか
    /** @internal */
    isLayoutLink: boolean;
    // 描く線の点の全部 (始点と終点を含む。縦と横だけで折れる)。描かない線には欄がない
    points?: Array<[number, number]>;
    // 線の向き (両端を含むいちばん内側の範囲の向き。集約した線は集約点のいる範囲の向き)。向きつきの経路の図だけ
    direction?: Direction;
    // 集約に入る線の、DocumentLayout.aggregates の添字
    aggregate?: number;
}

// 配置を終えた集約。1 つの join の行から同じ行き先へ入る 2 本以上の線を、枠の中の集約点に集める
export interface PlacedAggregate {
    // 描く側と選択で使うキー (`aggregate:<origin>>target`)
    key: string;
    target: number;
    sources: number[];
    // DocumentLayout.edges の添字
    edges: number[];
    commonParent: number;
    // 集約点を置く枠 (frames の添字)。ない組では欄がない
    frame?: number;
    // 集約点のいる範囲の向き (元の項目から集約点までの線の向き)
    inner: Direction;
    // 集約点から行き先への 1 本の向き
    outer: Direction;
    point: [number, number];
}

// 枠を広げた量。足さない側は欄がない。right と bottom は、集約点を置く場所と、そこから出る線を行き先の高さまで寄せる場所、
// top と left は、親を含まない箱へ入る線が枠の中で分かれる帯の幅 (メンバーの矩形の端から入口の側の辺まで)
export interface FrameRoom {
    right?: number;
    bottom?: number;
    top?: number;
    left?: number;
}

// ---- 線の道筋の計算に渡す値 ----

// ノードの題の 1 行目の場所。middle は箱の上の辺から 1 行目の真ん中まで、right は箱の左の辺から題の右端まで
export interface MeasuredTitle {
    middle: number;
    right: number;
    // 詳細をノードの中に開いているか
    open: boolean;
    // 下線がなく、箱で囲むノードか (消えたノード)
    boxed?: boolean;
}

// 描く側が測った値。ないノードとグループは、Rust の既定で扱う
export interface Measured {
    // ノードの番号ごと
    titles?: ReadonlyMap<number, MeasuredTitle>;
    // groups の並びの番号ごとの、枠のラベルの幅 (ロゴを含む)
    labels?: ReadonlyMap<number, number>;
}

// ノードの配置には入れず、道筋だけを求める線
export interface ExtraLine {
    source: number;
    target: number;
    kind: VisibleEdge['kind'];
    // 描く側が線を見分けるキー
    key: string;
}

// ---- 線の道筋の計算の結果 ----

// 枠の指し方。group は groups の並びの番号、member はその枠のメンバーのうち、配置に渡した番号がいちばん小さいノード。
// 同じグループでも、メンバーが離れていれば枠が 2 つ以上になるので、2 つで指す
export interface FramePlace {
    group: number;
    member: number;
}

// 線分や点が、どの物のどの辺と一緒に動くか。join は joins の添字、middle は辺と辺の真ん中、title は題の 1 行目の高さ
export interface RouteAnchor {
    on: { node: number } | { frame: FramePlace } | { join: number };
    side: 'left' | 'right' | 'top' | 'bottom' | 'middle' | 'title';
}

// 線 1 本の道筋。edge、ghost、extra は、どれか 1 つだけが入る
export interface RoutedLine {
    // DocumentLayout.edges の添字
    edge?: number;
    // 残像へ入る線の、GhostLayout.ghostEdges の添字
    ghost?: number;
    // 渡した extraLines の添字
    extra?: number;
    // 始点から行き先まで、角を丸める前の点。隣り合う 2 点は x か y が同じ
    points: Array<[number, number]>;
    // 集約に入る線の、集約点が points の何番目か
    joinAt?: number;
    // ツリーの線の、色を親から子へ変える所 (線分の番号と、その線分の始まりからの長さ)
    split?: { segment: number; length: number };
    // 重ねてよい線のまとまり。同じかどうかだけを見る番号
    bundle: number;
    // 行き先に三角があるか
    arrow: boolean;
    // 進む向きと逆へ戻る線か
    back: boolean;
    // ノードや枠をよけるのをあきらめた線か
    forced: boolean;
    // 線分ごとの、動かないほうの座標が一緒に動く相手。決められなければ null
    anchors: Array<RouteAnchor | null>;
    // 両端の [x, y] が一緒に動く相手
    startAnchors: [RouteAnchor | null, RouteAnchor | null];
    endAnchors: [RouteAnchor | null, RouteAnchor | null];
}

// 線を集める点。linesIn と linesOut は lines の添字、aggregates は DocumentLayout.aggregates の添字
export interface RoutedJoin {
    point: [number, number];
    xAnchor: RouteAnchor | null;
    yAnchor: RouteAnchor | null;
    linesIn: number[];
    linesOut: number[];
    aggregates: number[];
}

// 向きを書いた、配置上の親を含まない枠
export interface FrameEntry extends FramePlace {
    // 根の配置上の親
    parent: number;
    // 枠のいちばん上のノードたち (兄弟の並びの順)
    roots: number[];
    // 枠の中の向きと、枠のすぐ外の向き
    direction: Direction;
    outerDirection: Direction;
    // 枠の線が見えるか
    drawn: boolean;
}

export interface Routing {
    // 描く線だけ
    lines: RoutedLine[];
    joins: RoutedJoin[];
    // ドキュメントの順
    frameEntries: FrameEntry[];
    // ふつうの場所から動かす枠のラベルだけ。dx は枠の左の辺からの差
    labelShifts: Array<FramePlace & { dx: number }>;
    // 線を含めた図の範囲。枠のラベルの行は含まない
    bounds: Rect;
    // 計算の数え。描く側は読まない
    stats: { forced: number; overBudget: number; tight: number; pushed: number; widened: number; hitLimit: boolean };
}

// layoutDocument の結果。枠は配置の後の矩形 (outline) つき
export interface DocumentLayout {
    // 射影の結果。向きつきの経路では、集約の行き先の配置上の親を付け替えた後
    graph: VisibleGraph;
    frames: Array<Frame & { outline: Rect | null; room?: FrameRoom }>;
    rects: Map<number, Rect>;
    // 本体の左に確保した余白の幅
    gaps: Map<number, number>;
    edges: PlacedEdge[];
    bounds: Rect;
    plannedX: Map<number, number>;
    nodeSize: Map<number, [number, number]>;
    // 採った配置が何回目か (1 始まり)。まとまりにできない枠がなければ 1
    passes: number;
    // 見えているノードごとの、いちばん内側の範囲の向き。向きつきの経路に入らない図では空 (ないノードは LR と読む)
    nodeDirections: Map<number, Direction>;
    // 集約。集約のない図では空
    aggregates: PlacedAggregate[];
    // 線の道筋と、枠の入口
    routing: Routing;
}

// 境界の JSON の形。nodeDirections と aggregates は空なら欄がない
interface RawDocumentLayout extends Omit<DocumentLayout, 'graph' | 'rects' | 'gaps' | 'plannedX' | 'nodeSize' | 'nodeDirections' | 'aggregates'> {
    graph: RawVisibleGraph;
    rects: Array<[number, Rect]>;
    gaps: Array<[number, number]>;
    plannedX: Array<[number, number]>;
    nodeSize: Array<[number, [number, number]]>;
    nodeDirections?: Array<[number, Direction]>;
    aggregates?: PlacedAggregate[];
}

type LayoutModel = Pick<GraphModel, 'groups' | 'groupsOf'>;

interface LayoutRequest {
    direction?: Direction;
    hasHiddenRoot?: boolean;
    measured?: Measured;
    extraLines?: readonly ExtraLine[];
}

// 配置と道筋の計算の、どちらの入口にも渡す欄
function requestOf(input: LayoutInput, model: LayoutModel, { direction, hasHiddenRoot, measured, extraLines }: LayoutRequest): object {
    const { paddingX, spacingHorizontal, spacingVertical, spacingDepthDown } = LAYOUT_DEFAULTS;
    const hiddenRoot = hasHiddenRoot ? input.nodes[0]?.id : undefined;
    const lineWidth = hasHiddenRoot ? { ...LINE_WIDTH, scale: LINE_WIDTH.scale * 2 } : LINE_WIDTH;
    return {
        input,
        groups: model.groups,
        groupsOf: [...model.groupsOf],
        options: { paddingX, spacingHorizontal, spacingVertical, lineWidth, ...(spacingDepthDown === undefined ? {} : { spacingDepthDown }), ...(direction === undefined ? {} : { direction }) },
        ...(measured === undefined ? {} : { measured: { titles: [...(measured.titles ?? [])], labels: [...(measured.labels ?? [])] } }),
        ...(extraLines === undefined ? {} : { extraLines }),
        ...(hiddenRoot === undefined ? {} : { hiddenRoot }),
    };
}

// 射影から配置までを 1 回の呼び出しで行う (view の配置)。間隔は配置の既定値 (LAYOUT_DEFAULTS) で、枠の余白は Rust の中で前回の配置から求める。
// 配置に失敗したとき (横位置の制約に閉路があるなど) は、Rust の LayoutError の文面の MarkdagError を投げる。
// hasHiddenRoot は、先頭のノードが、最上位にいくつも並べるための描かない根のとき。深さが 1 つ増えるので、線の太さをその子から数えた深さで決めさせる。
// extraLines はノードと枠の矩形を変えない。measured は線の道筋のほかに、線が着けない行き先を右へ送るかの調べに使うので、
// 題の高さによっては行き先の場所が変わる
export function layoutDocument(input: LayoutInput, model: LayoutModel, options: LayoutRequest = {}): DocumentLayout {
    const raw = callJson<RawDocumentLayout>('layout_document', { ...requestOf(input, model, options), maxPasses: null });
    return {
        ...raw,
        graph: visibleGraphOf(raw.graph),
        rects: new Map(raw.rects),
        gaps: new Map(raw.gaps),
        plannedX: new Map(raw.plannedX),
        nodeSize: new Map(raw.nodeSize),
        nodeDirections: new Map(raw.nodeDirections ?? []),
        aggregates: raw.aggregates ?? [],
    };
}

// 並べ終えたノードの矩形をそのまま使い、線の道筋だけを求める (配置を外の関数に任せた図)。行き先を先の列へ送る計算と、列の間を広げる計算はしない。
// RoutedLine の edge は、同じ入力の射影 (project) の edges の添字になる。枠は、いつもの余白で rects のまわりに作る
export function routeDocument(input: LayoutInput, model: LayoutModel, rects: ReadonlyMap<number, Rect>, options: LayoutRequest = {}): Routing {
    return callJson<Routing>('route_document', { ...requestOf(input, model, options), rects: [...rects] });
}

// ---- JS に写しを残す関数 (描画とアニメーションの毎コマで使うので wasm を呼ばない。Rust の bounds_of と同じ) ----

export function boundsOf(rects: Iterable<Rect>): Rect {
    let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
    // 線の点まで数えると数十万になるので、Math.min の引数に並べない (数に限りがある)
    for (const { x, y, width, height } of rects) {
        x1 = Math.min(x1, x);
        y1 = Math.min(y1, y);
        x2 = Math.max(x2, x + width);
        y2 = Math.max(y2, y + height);
    }
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}
