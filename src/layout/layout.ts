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
    spacingHorizontal: 80,
    spacingVertical: 5,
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
    // 線の端。LR の線は始点の下線の右端と、終点の下線の左端。TB の線は始点の下線の中央と、終点の上の辺の中央。
    // 集約した線の target は行き先の入る点。上へ戻る線は始点の上の辺の中央から出て終点の下線の中央へ入り、
    // 後ろへ戻る線は下線の左端から出て右端へ入り、兄弟の右の外を回る線は下線の右端で出入りする
    source: [number, number];
    target: [number, number];
    // 配置上の親子を結ぶ線かどうか
    /** @internal */
    isLayoutLink: boolean;
    // 経路を自前で決める方式が返す中継点 (始点と終点を含む)。ない場合は、始点と終点を 1 本の曲線で結ぶ。
    // 集約した線では始点から集約点を経て行き先の入る点まで。兄弟の親から親を含まない枠 (兄弟だけを囲み、外と違う向き) の
    // メンバーへ入る木の線では [出る点, 入口, 角, 入る点] で、終点は枠の向きの辺 (上から下は上の辺の中央、左から右は左の辺の下の端)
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
    // 集約点から行き先の入る点まで (両端を含む)。向きが同じか枠がなければ 2 点、違えば枠の外を通る 4 点。
    // 行き先の兄弟を回るときは途中の点が増える (途中の点は通り道の目安で、描く線の形は描く側が決める)
    route: Array<[number, number]>;
}

// 兄弟か、別の枠の見出しの下を回る線と、線の間にいるノード (上から下の範囲の中)。描く側がこのノードの下線の下に通り道を置く
export interface EdgeUnderSiblings {
    // DocumentLayout.edges の添字
    edge: number;
    // 始点の兄弟と、終点の兄弟。間の内側の枠の見出しに線が当たるときは、その見出しも入る
    source: number[];
    target: number[];
    // 下を渡る別の枠の見出し (始点から終点への順)。空なら欄がない
    headings?: UnderHeading[];
}

// 線が下を渡る、別の枠の見出しの列。列のすぐ下をふさぐ内側の枠の見出しも入る
export interface UnderHeading {
    row: number[];
    // 横に渡る範囲の、左の端と右の端のノード
    across: number[];
}

// 枠を広げた量。足さない側は欄がない。right と bottom は集約点の場所、
// top と left は親を含まない箱へ入る線を並べる帯の幅 (メンバーの矩形の端から入口の側の辺まで)
export interface FrameRoom {
    right?: number;
    bottom?: number;
    top?: number;
    left?: number;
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
    // 兄弟か、別の枠の見出しの下を回る線。そういう線のない図では空
    underSiblings: EdgeUnderSiblings[];
}

// 境界の JSON の形。nodeDirections、aggregates、underSiblings は空なら欄がない
interface RawDocumentLayout extends Omit<DocumentLayout, 'graph' | 'rects' | 'gaps' | 'plannedX' | 'nodeSize' | 'nodeDirections' | 'aggregates' | 'underSiblings'> {
    graph: RawVisibleGraph;
    rects: Array<[number, Rect]>;
    gaps: Array<[number, number]>;
    plannedX: Array<[number, number]>;
    nodeSize: Array<[number, [number, number]]>;
    nodeDirections?: Array<[number, Direction]>;
    aggregates?: PlacedAggregate[];
    underSiblings?: EdgeUnderSiblings[];
}

// 射影から配置までを 1 回の呼び出しで行う (view の配置)。間隔は配置の既定値 (LAYOUT_DEFAULTS) で、枠の余白は Rust の中で前回の配置から求める。
// 配置に失敗したとき (横位置の制約に閉路があるなど) は、Rust の LayoutError の文面の MarkdagError を投げる。
// hasHiddenRoot は、先頭のノードが、最上位にいくつも並べるための描かない根のとき。深さが 1 つ増えるので、線の太さをその子から数えた深さで決めさせる
export function layoutDocument(
    input: LayoutInput,
    model: Pick<GraphModel, 'groups' | 'groupsOf'>,
    options: { direction?: Direction; hasHiddenRoot?: boolean } = {},
): DocumentLayout {
    const { paddingX, spacingHorizontal, spacingVertical } = LAYOUT_DEFAULTS;
    const lineWidth = options.hasHiddenRoot ? { ...LINE_WIDTH, scale: LINE_WIDTH.scale * 2 } : LINE_WIDTH;
    const raw = callJson<RawDocumentLayout>('layout_document', {
        input,
        groups: model.groups,
        groupsOf: [...model.groupsOf],
        options: { paddingX, spacingHorizontal, spacingVertical, lineWidth, ...(options.direction === undefined ? {} : { direction: options.direction }) },
        maxPasses: null,
    });
    return {
        ...raw,
        graph: visibleGraphOf(raw.graph),
        rects: new Map(raw.rects),
        gaps: new Map(raw.gaps),
        plannedX: new Map(raw.plannedX),
        nodeSize: new Map(raw.nodeSize),
        nodeDirections: new Map(raw.nodeDirections ?? []),
        aggregates: raw.aggregates ?? [],
        underSiblings: raw.underSiblings ?? [],
    };
}

// ---- JS に写しを残す関数 (描画とアニメーションの毎コマで使うので wasm を呼ばない。Rust の bounds_of と同じ) ----

export function boundsOf(rects: Rect[]): Rect {
    const x1 = Math.min(...rects.map((rect) => rect.x));
    const y1 = Math.min(...rects.map((rect) => rect.y));
    const x2 = Math.max(...rects.map((rect) => rect.x + rect.width));
    const y2 = Math.max(...rects.map((rect) => rect.y + rect.height));
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}
