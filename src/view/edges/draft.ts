// ノードから線を引くドラッグの途中に出す線。相手のノードに重ねている間は、離したあとの線と同じ辺の同じ所に入れる。
// 途中はノードも枠も避けない折れ線にし、避けるのは離したあとの配置に任せる。計算だけで、DOM に触らない
import type { PlacedEdge, Rect } from '../../layout/layout';
import type { Direction } from '../../model/model';
import { cleaned, CORNER, elbow, ENTER_STRAIGHT_MIN, rounded, type ElbowEnds, type Point } from './polyline';

// 重ねている相手のノードか、マウスカーソルの位置 (図の領域の左上からの px)
export type DraftEnd = { node: number } | { x: number; y: number };

// paths の d と end は、図の領域の左上からの px。d は終わりの点から始点へ向けて書く (合流で重なる所の破線の切れ目がそろい、1 本に見える)。
// scale は、図の線と同じ割合で太さを変えるための、図の倍率
export interface LinkDraft {
    paths: string[];
    end: { x: number; y: number };
    scale: number;
}

// ひとまとまりに置くグループ。枠を見せるものと、向きだけを書いたもの。direction は、向きを書いたものだけにある
interface Frame {
    direction?: Direction;
    members: ReadonlySet<number>;
}

// 今の図から読むもの。長さは、図の倍率を掛ける前
export interface DraftDiagram {
    // 図の座標から、図の領域の左上からの px への直し方
    transform: { x: number; y: number; k: number };
    // 配置の矩形。左右に padding の余白を含む
    rects: ReadonlyMap<number, Rect>;
    padding: number;
    direction: Direction;
    // 文書のグループと、ノードの入るグループ
    groups: ReadonlyArray<{ id: string; boundary?: boolean; direction?: Direction }>;
    groupsOf: ReadonlyMap<number, readonly string[]>;
    // ノードのいる範囲の向き
    directionOf: (id: number) => Direction;
    // 配置上の親
    parentOf: (id: number) => number | undefined;
    // 図に出ている線。ツリーの線も含む
    edges: readonly PlacedEdge[];
    // direction の範囲を通って、進む向きのままノードに入る矢印の終わりの点
    entryOf: (id: number, rect: Rect, direction: Direction) => Point;
    // 題の 1 行目の真ん中の高さ
    titleOf: (id: number, rect: Rect) => number;
}

// 矢印の入る所。path は決まった道で、最後の点が矢印の終わり。enter は path の最初の点に入る向き
interface Landing {
    path: Point[];
    enter: NonNullable<ElbowEnds['enter']>;
}

interface Start {
    at: Point;
    leave: ElbowEnds['leave'];
}

// 矢印の終わりの点と、上下の辺の間
const ARROW_GAP = 4;
// 下から入る矢印を、下の辺の真ん中から右へずらす幅と、ノードの端から残す幅。真ん中からは、相手のノード自身の線が出る
const BELOW_ASIDE = 12;
const EDGE_KEPT = 2;
// 線がノードのまわりに空ける幅
const CLEAR = { side: 5, above: 1, below: 6 };
// 兄弟の下の端から、兄弟の間へ上がり始める所まで
const GAP_DROP = 8;
// 兄弟の間から横に入る矢印の終わりを、ノードの中へ入れる長さ。間が狭く、矢じりが外に収まらない
const INTO_NODE = 4;
// 隣り合うノードの端の、丸めの差とみなす幅
const TOUCHING = 0.5;

const right = (rect: Rect): number => rect.x + rect.width;
const bottom = (rect: Rect): number => rect.y + rect.height;
const middle = (rect: Rect): number => rect.x + rect.width / 2;

function framesOf({ groups, groupsOf }: DraftDiagram): Frame[] {
    return groups.flatMap(({ id, boundary, direction }) => {
        if (!boundary && direction === undefined) return [];
        const members = new Set([...groupsOf].flatMap(([node, inside]) => (inside.includes(id) ? [node] : [])));
        return [{ direction, members }];
    });
}

// ほかの枠と一部だけメンバーを分け合う枠か。ひとまとまりには動かない
function isTorn({ members }: Frame, frames: readonly Frame[]): boolean {
    return frames.some((other) => {
        const shared = [...members].filter((id) => other.members.has(id)).length;
        return shared > 0 && shared < members.size && shared < other.members.size;
    });
}

// ids の全部を含む、いちばん内側の範囲の向き。ひとまとまりに置けないグループでは書いた向きが効かず、メンバーの向きが変わらない
function directionAround(ids: readonly number[], frames: readonly Frame[], { direction, directionOf }: DraftDiagram): Direction {
    let inner: Frame | null = null;
    for (const frame of frames) {
        if (frame.direction === undefined || (inner && frame.members.size >= inner.members.size)) continue;
        if (ids.every((id) => frame.members.has(id)) && [...frame.members].some((id) => directionOf(id) === frame.direction)) inner = frame;
    }
    return inner?.direction ?? direction;
}

// 並ぶ順を決めている線か。すでに戻っている線は決めていない
function isOrdering({ edge, source, target, direction, aggregate }: PlacedEdge, frames: readonly Frame[], diagram: DraftDiagram): boolean {
    // 集約した線の direction は集約点のいる範囲のもので、両端の並ぶ向きとは限らない
    const along = aggregate === undefined ? direction : directionAround([edge.source, edge.target], frames, diagram);
    return !edge.excludedFromLayout && (along === 'TB' ? target[1] > source[1] : target[0] > source[0]);
}

// 離したあとも、相手が始点より手前に残るか。ふつうは相手が始点の先へ動くが、枠は中のノードごと動くので、
// 相手の枠から始点の枠へ進む順がほかの線で決まっていると動かない
function staysBehind(source: number, target: number, frames: readonly Frame[], diagram: DraftDiagram): boolean {
    // 1 つに動くまとまり。2 つを分ける枠のうち、いちばん外側のもの。枠の外のノードは、そのノードだけ
    const units = new Map<number, Frame>();
    for (const frame of [...frames].sort((a, b) => a.members.size - b.members.size)) {
        if ((frame.members.has(source) && frame.members.has(target)) || isTorn(frame, frames)) continue;
        for (const id of frame.members) units.set(id, frame);
    }
    const unitOf = (id: number): Frame | number => units.get(id) ?? id;
    const next = new Map<Frame | number, Array<Frame | number>>();
    for (const placed of diagram.edges) {
        if (!isOrdering(placed, frames, diagram)) continue;
        const from = unitOf(placed.edge.source);
        next.set(from, [...(next.get(from) ?? []), unitOf(placed.edge.target)]);
    }
    const ahead = new Set([unitOf(target)]);
    // 集合に足したまとまりも、同じ繰り返しの中で続けてたどる
    for (const unit of ahead) for (const to of next.get(unit) ?? []) ahead.add(to);
    return ahead.has(unitOf(source));
}

// 縦に並ぶ隣のノードとの間が、矢印の入れない狭さか。上の兄弟は、間が広くてもよけて横から入る
function isStacked(target: number, rect: Rect, side: 'above' | 'below', { rects, parentOf }: DraftDiagram): boolean {
    const parent = parentOf(target);
    const reach = ARROW_GAP + ENTER_STRAIGHT_MIN + (side === 'above' ? CLEAR.below : CLEAR.above);
    return [...rects].some(([id, other]) => {
        if (id === target || Math.min(right(other), right(rect)) <= Math.max(other.x, rect.x)) return false;
        const gap = side === 'above' ? rect.y - bottom(other) : other.y - bottom(rect);
        return gap >= -TOUCHING && (gap < reach || (side === 'above' && parent !== undefined && parentOf(id) === parent));
    });
}

// 横に並ぶ隣のノードとの、矢印の入れない狭さのすき間。x はすき間の真ん中、below は隣のノードの下で曲がれる高さ
function gapBeside(target: number, rect: Rect, height: number, side: 'left' | 'right', { rects }: DraftDiagram): { x: number; below: number } | null {
    const edge = side === 'left' ? rect.x : right(rect);
    const near = [...rects].flatMap(([id, other]) => {
        const facing = side === 'left' ? right(other) : other.x;
        const width = side === 'left' ? edge - facing : facing - edge;
        const isLevel = other.y < height && height < bottom(other) + CLEAR.below;
        return id !== target && isLevel && width >= -TOUCHING && width < ENTER_STRAIGHT_MIN + CLEAR.side ? [{ width, x: (edge + facing) / 2, below: bottom(other) + GAP_DROP }] : [];
    });
    return near.sort((a, b) => a.width - b.width)[0] ?? null;
}

// 矢印が相手のどの辺のどこへ入るか。今の位置ではなく、離したあとに並ぶ順で決める。
// 進む線は進む向きのまま入り、戻る線は縦の図では下から、2 つの向きが混ざる横の図では右から入る。その辺が兄弟でふさがれていれば、別の辺から入る
function landingOn(target: number, rect: Rect, sources: readonly number[], diagram: DraftDiagram): Landing {
    const { directionOf, entryOf, titleOf } = diagram;
    const frames = framesOf(diagram);
    const direction = directionAround([...sources, target], frames, diagram);
    const usual = entryOf(target, rect, direction);
    const isBack = sources.some((id) => staysBehind(id, target, frames, diagram));
    const title = titleOf(target, rect);
    const isInColumn = directionOf(target) === 'LR';
    if (direction === 'TB') {
        if (isInColumn && isStacked(target, rect, isBack ? 'below' : 'above', diagram)) return { path: [[right(rect), title]], enter: 'left' };
        if (!isBack) return { path: [usual], enter: 'down' };
        const aside = Math.min(BELOW_ASIDE, Math.max(0, rect.width / 2 - EDGE_KEPT));
        return { path: [[middle(rect) + aside, bottom(rect) + ARROW_GAP]], enter: 'up' };
    }

    const isFromRight = isBack && [...sources, target].some((id) => directionOf(id) === 'TB');
    const [x, height] = isFromRight ? [right(rect), title] : usual;
    const gap = isInColumn ? null : gapBeside(target, rect, height, isFromRight ? 'right' : 'left', diagram);
    if (!gap) return { path: [[x, height]], enter: isFromRight ? 'left' : 'right' };
    return { path: [[gap.x, gap.below], [gap.x, height], [x + (isFromRight ? -INTO_NODE : INTO_NODE), height]], enter: 'up' };
}

// 同じ向きに出る始点の全部から to へ行く折れ線の引き方。どの始点からの線も同じ所で曲げ、途中から 1 本に見せる
function gathering(together: readonly Point[], to: Point, ends: ElbowEnds): (start: Point) => Point[] {
    const [along, across]: [0 | 1, 0 | 1] = ends.leave === 'right' ? [0, 1] : [1, 0];
    const placed = (forward: number, aside: number): Point => (ends.leave === 'right' ? [forward, aside] : [aside, forward]);
    const front = Math.max(...together.map((start) => start[along]));
    const lineFrom = (aside: number): Point[] => elbow(placed(front, aside), to, ends);
    const nearest = together.map((start) => start[across]).reduce((best, aside) => (Math.abs(aside - to[across]) < Math.abs(best - to[across]) ? aside : best));
    const [, turn, ...around] = lineFrom(nearest);
    // 5 つの線分で相手の後ろへ回る線は、回る所が始点の高さで変わるので、相手にいちばん近い始点の線に集める
    if (turn && around.length === 4) return (start) => cleaned([start, placed(turn[along], start[across]), ...around]);
    return (start) => cleaned([start, ...lineFrom(start[across])]);
}

function linesTo(starts: readonly Start[], to: Point, enter?: Landing['enter']): Point[][] {
    const lines = new Map(
        [...new Set(starts.map(({ leave }) => leave))].map((leave) => {
            const together = starts.filter((start) => start.leave === leave).map(({ at }) => at);
            return [leave, gathering(together, to, { leave, enter })];
        }),
    );
    return starts.flatMap(({ at, leave }) => [lines.get(leave)?.(at) ?? []]);
}

// 始点は、左から右の範囲のノードは箱の右の辺の真ん中、上から下の範囲のノードは箱の下の辺の真ん中。
// 図にない始点からは引かない。相手のノードが図になければ null
export function draftOf(sources: readonly number[], end: DraftEnd, diagram: DraftDiagram): LinkDraft | null {
    const { rects, padding, directionOf, transform: { x, y, k } } = diagram;
    const from = sources.flatMap((id): Array<[number, Rect]> => {
        const rect = rects.get(id);
        return rect ? [[id, rect]] : [];
    });
    const starts = from.map(([id, rect]): Start => (directionOf(id) === 'TB' ? { at: [middle(rect), bottom(rect)], leave: 'down' } : { at: [right(rect) - padding, rect.y + rect.height / 2], leave: 'right' }));

    let landing: { path: Point[]; enter?: Landing['enter'] };
    if ('node' in end) {
        const rect = rects.get(end.node);
        if (!rect || from.length === 0) return null;
        landing = landingOn(end.node, rect, from.map(([id]) => id), diagram);
    } else landing = { path: [[(end.x - x) / k, (end.y - y) / k]] };

    const onScreen = (point: Point): Point => [point[0] * k + x, point[1] * k + y];
    const [first, ...rest] = landing.path as [Point, ...Point[]];
    const paths = linesTo(starts, first, landing.enter).map((points) => rounded(cleaned([...points, ...rest]).map(onScreen).reverse(), () => CORNER * k).d);
    const [endX, endY] = onScreen(rest.at(-1) ?? first);
    return { paths, end: { x: endX, y: endY }, scale: k };
}
