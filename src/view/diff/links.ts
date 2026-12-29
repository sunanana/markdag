// 差分の線の形の計算。DOM に触らない。
// - 前の場所と今の場所の箱を結ぶ、3 つの線分の折れ線と、その上を進む点 (動いたノードを結ぶ線と、移動のコピーの道)。ノードや枠は避けない
// - 図の線の形を、残像の箱の枠まで伸ばした形
// - 終わりで重なる破線の、始まりのずれ
import type { Rect } from '../../layout/layout';
import type { Direction } from '../../model/model';
import { axisOf, cleaned, rounded, type Piece, type Point } from '../edges/polyline';

export interface BoxLink {
    // 箱の外だけを通る、描く線
    line: Point[];
    // 箱の真ん中から真ん中まで。描く線と同じ所を通る
    path: Point[];
}

// 行き先の箱の手前で曲がるまでの長さ (px) と、すき間がこれより狭ければ真ん中で曲がる幅
const TURN_BEFORE = 24;
const NARROW = 40;
// 1 回の移動の長さ (ミリ秒) と、道の 1px あたりのミリ秒
const TRAVEL = { min: 1400, max: 3200, perPixel: 5 };

const swapPoint = ([x, y]: Point): Point => [y, x];
const swapRect = ({ x, y, width, height }: Rect): Rect => ({ x: y, y: x, width: height, height: width });

// 横 → 縦 → 横。2 つの箱が横に離れていなければ null
function acrossGap(from: Rect, to: Rect, margin: number): BoxLink | null {
    const isAhead = to.x >= from.x + from.width;
    const sign = isAhead ? 1 : -1;
    const [start, end] = isAhead ? [from.x + from.width + margin, to.x - margin] : [from.x - margin, to.x + to.width + margin];
    const gap = (end - start) * sign;
    if (gap <= 0) return null;
    const [y0, y1] = [from.y + from.height / 2, to.y + to.height / 2];
    const turn = gap < NARROW ? (start + end) / 2 : end - sign * TURN_BEFORE;
    const turns: Point[] = [
        [turn, y0],
        [turn, y1],
    ];
    return {
        line: cleaned([[start, y0], ...turns, [end, y1]]),
        path: cleaned([[from.x + from.width / 2, y0], ...turns, [to.x + to.width / 2, y1]]),
    };
}

// 端は箱から margin だけ外。図の向き (行き先の側) に離れていればその向きに結び、離れていなければもう一方の向きに結ぶ。
// どちらにも重なっている箱どうしは null
export function linkBetween(from: Rect, to: Rect, direction: Direction, margin: number): BoxLink | null {
    const sideways = (): BoxLink | null => acrossGap(from, to, margin);
    const upright = (): BoxLink | null => {
        const link = acrossGap(swapRect(from), swapRect(to), margin);
        return link && { line: link.line.map(swapPoint), path: link.path.map(swapPoint) };
    };
    return direction === 'TB' ? (upright() ?? sideways()) : (sideways() ?? upright());
}

function pointOn(piece: Piece, ratio: number): Point {
    if (piece.kind === 'line') {
        const place = piece.from + (piece.to - piece.from) * ratio;
        return piece.axis === 'x' ? [piece.at, place] : [place, piece.at];
    }
    // 角の弧は短いので、2 次ベジェの t を長さの割合で代える
    const [a, b, c] = [(1 - ratio) ** 2, 2 * ratio * (1 - ratio), ratio ** 2];
    const at = (axis: 0 | 1): number => a * piece.enter[axis] + b * piece.corner[axis] + c * piece.leave[axis];
    return [at(0), at(1)];
}

export const lengthOfPath = (path: readonly Point[]): number => rounded(path).length;

// 角を丸めた道を長さで count 等分する点 (両端を含むので count + 1 個)
export function evenPointsOf(path: readonly Point[], count: number): Point[] {
    const { pieces, length } = rounded(path);
    const [first, last] = [path[0], path.at(-1)];
    if (!first || !last) return [];
    let index = 0;
    return Array.from({ length: count + 1 }, (_, step) => {
        if (step === 0 || pieces.length === 0) return first;
        if (step === count) return last;
        const wanted = (length * step) / count;
        while (index < pieces.length - 1 && (pieces[index] as Piece).start + (pieces[index] as Piece).length < wanted) index += 1;
        const piece = pieces[index] as Piece;
        return pointOn(piece, Math.min(1, Math.max(0, (wanted - piece.start) / piece.length)));
    });
}

export const travelTimeOf = (length: number): number => Math.min(TRAVEL.max, Math.max(TRAVEL.min, length * TRAVEL.perPixel));

// 描く線の形。points は角を丸める前の点で、length は丸めたあとの長さ
export interface LineShape {
    d: string;
    points: readonly Point[];
    length: number;
}

export function shapeThrough(points: readonly Point[]): LineShape {
    const { d, length } = rounded(points);
    return { d, points, length };
}

// 線の進む向きのまま、箱の枠の近いほうの辺に合わせた端。beside は端の隣の点
function onFrame(end: Point, beside: Point, box: Rect | null, margin: number): Point {
    if (box === null) return end;
    return axisOf(beside, end) === 'x'
        ? [end[0], beside[1] < end[1] ? box.y - margin : box.y + box.height + margin]
        : [beside[0] < end[0] ? box.x - margin : box.x + box.width + margin, end[1]];
}

// 残像には下線がないので、残像の側の端を、箱の枠 (箱から margin だけ外) に合わせる。from と to は残像の箱で、残像でない側は null
export function reachingBoxes(shape: LineShape, from: Rect | null, to: Rect | null, margin: number): LineShape {
    if (from === null && to === null) return shape;
    const { d, length } = shape;
    // 図の線の点には、動きの間に曲げるために、同じ所に重ねた点がある
    const points = cleaned(shape.points);
    const [first, second, before, last] = [points[0], points[1], points.at(-2), points.at(-1)];
    if (!first || !second || !before || !last) return shape;
    const [start, end] = [onFrame(first, second, from, margin), onFrame(last, before, to, margin)];
    const farther = (moved: Point, own: Point, beside: Point): number => Math.hypot(moved[0] - beside[0], moved[1] - beside[1]) - Math.hypot(own[0] - beside[0], own[1] - beside[1]);
    // 端の線分が残っていれば伸び縮みさせ、角の弧だけで終わっていれば線分を足す
    const led = d.replace(/^M([^LQ]*)([LQ])/, (_, own: string, next: string) => `M${start.join()}${next === 'Q' ? `L${own}` : ''}${next}`);
    return {
        d: /L[^LQ]*$/.test(led) ? led.replace(/L[^LQ]*$/, `L${end.join()}`) : `${led}L${end.join()}`,
        points: [start, ...points.slice(1, -1), end],
        length: length + farther(start, first, second) + farther(end, last, before),
    };
}

// 線ごとの、破線の始まりのずれ。同じ kind の線が終わりで重なると、始まりの違いで破線のすき間が埋まり、実線に見える。
// 終わりを共有する線だけ、終わりからの長さで破線をそろえる。period は破線の 1 周期で、ない種類はそろえない
export function dashStarts(lines: ReadonlyArray<{ kind: string; period: number | undefined; shape: LineShape | undefined }>): number[] {
    const ends = lines.map(({ kind, period, shape }) => {
        const [before, last] = cleaned(shape?.points ?? []).slice(-2);
        return period !== undefined && before && last ? `${kind} ${axisOf(before, last)} ${last.map((place) => place.toFixed(1)).join()}` : null;
    });
    const counts = new Map<string, number>();
    for (const end of ends) if (end !== null) counts.set(end, (counts.get(end) ?? 0) + 1);
    return lines.map(({ period, shape }, index) => {
        const end = ends[index] ?? null;
        const rest = shape && period !== undefined && end !== null && (counts.get(end) ?? 0) > 1 ? shape.length % period : 0;
        return rest === 0 ? 0 : -rest;
    });
}
