// 線をまとめた数 (×N) を置く場所を探す。その線だけが通る所のそばで、ほかの物に重ならない所を選ぶ。計算だけで、DOM に触らない
import type { Rect } from '../../layout/layout';
import type { Direction } from '../../model/model';
import { SAME_POINT, type Axis, type Drawn, type Piece, type Point, type Range } from './polyline';
import { axesOf } from './stretch';

export interface Size {
    width: number;
    height: number;
}

// ×N を重ねない相手
export interface BadgeAround {
    own: Drawn;
    // ノードの箱、枠のラベル、開閉の丸
    texts: readonly Rect[];
    // ほかの線
    lines: ReadonlyArray<Pick<Drawn, 'pieces' | 'box'>>;
    frames: readonly Rect[];
    // もう置いた ×N
    taken: readonly Rect[];
    // 矢じり (自分の線のものも)
    arrows?: readonly Rect[];
}

export interface BadgeInput extends BadgeAround {
    // その線だけが通る区間
    alone: readonly Range[];
    size: Size;
}

// 線のどこのどちら側に置くか。side の -1 は線の上か左、1 は下か右
export interface BadgePlace {
    // own の点の列での線分の番号と、その線分の始まりからの割合
    segment: number;
    ratio: number;
    side: -1 | 1;
    // 線と ×N の間。省いたらふだんの間隔
    gap?: number;
}
// x と y は、×N の矩形の左上
export interface BadgeSpot extends BadgePlace {
    x: number;
    y: number;
}

// 線と ×N の間 (px)
const LINE_GAP = 4;
// 線と枠の辺の太さの半分とみなす幅 (px)
const LINE_HALF = 1;
// 重なる相手ごとの重さ。near は、重ならないが、自分の線より近くをほかの線が通る (どの線の数か分かりにくい)
const WEIGHT = { text: 100, line: 10, arrow: 10, frame: 3, near: 1 };
// 試す場所 (まっすぐな所の長さに対する割合)。前のものほど先に試す
const RATIOS = [1 / 2, 1 / 3, 2 / 3];
// 上のどこも空いていないときに足す場所。真ん中に近い順
const FINE_STEPS = 24;
const FINE_RATIOS = Array.from({ length: FINE_STEPS - 1 }, (_, index) => (index + 1) / FINE_STEPS).sort((a, b) => Math.abs(a - 1 / 2) - Math.abs(b - 1 / 2));
const TIGHT_GAP = 1.5;
// 開閉の丸のそばに置くときの、丸の縁からの間隔と、丸の真ん中から ×N までの上限 (丸の半径 1 つ分ほど離れた所まで)
const FOLD_GAPS = [0.5, 2, 3.5, 5];
const FOLD_REACH = 12.5;
// 丸のすぐそばが空いていないときに、線に沿って離していく刻みと、離してよい長さ
const FOLD_STEP = 2;
const FOLD_FAR = 64;
// 矢じりの、線の終わりから根元までと先までの長さと、太さの半分 (px)
const ARROW = { back: 9.8, ahead: 1.4, half: 5.6 };

type LinePiece = Extract<Piece, { kind: 'line' }>;

// 線のまっすぐな一続き。parts は、点の列の線分ごとの部品
interface Run {
    axis: Axis;
    at: number;
    start: number;
    length: number;
    parts: LinePiece[];
}

function runsOf(pieces: readonly Piece[]): Run[] {
    const runs: Run[] = [];
    let isOpen = false;
    for (const piece of pieces) {
        const last = runs.at(-1);
        if (piece.kind === 'arc') {
            isOpen = false;
        } else if (isOpen && last && last.axis === piece.axis && last.at === piece.at) {
            last.length += piece.length;
            last.parts.push(piece);
        } else {
            runs.push({ axis: piece.axis, at: piece.at, start: piece.start, length: piece.length, parts: [piece] });
            isOpen = true;
        }
    }
    return runs;
}

const meets = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const grown = ({ x, y, width, height }: Rect, by: number): Rect => ({ x: x - by, y: y - by, width: width + by * 2, height: height + by * 2 });
const between = ([ax, ay]: Point, [bx, by]: Point): Rect => ({ x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) });

// 線が box を通るか。弧は、角の点を通る折れ線とみなす
function crosses({ pieces, box: around }: Pick<Drawn, 'pieces' | 'box'>, box: Rect): boolean {
    const reach = grown(box, LINE_HALF);
    if (!meets(grown(around, LINE_HALF), reach)) return false;
    return pieces.some((piece) => {
        if (piece.kind === 'arc') return meets(between(piece.enter, piece.corner), reach) || meets(between(piece.corner, piece.leave), reach);
        return meets(piece.axis === 'x' ? between([piece.at, piece.from], [piece.at, piece.to]) : between([piece.from, piece.at], [piece.to, piece.at]), reach);
    });
}

// 枠の 4 辺のどれかが box を通るか。枠の中に収まっているだけなら通らない
function crossesFrame(frame: Rect, box: Rect): boolean {
    const inside = grown(frame, -LINE_HALF);
    const isInside = box.x >= inside.x && box.y >= inside.y && box.x + box.width <= inside.x + inside.width && box.y + box.height <= inside.y + inside.height;
    return meets(grown(frame, LINE_HALF), box) && !isInside;
}

// 線の終わりに付く矢じりを囲む矩形
export function arrowOf({ pieces }: Pick<Drawn, 'pieces'>): Rect | null {
    const last = pieces.at(-1);
    if (last?.kind !== 'line') return null;
    const sign = Math.sign(last.to - last.from);
    const [low, high] = [last.to - sign * ARROW.back, last.to + sign * ARROW.ahead].sort((a, b) => a - b) as [number, number];
    if (last.axis === 'x') return { x: last.at - ARROW.half, y: low, width: ARROW.half * 2, height: high - low };
    return { x: low, y: last.at - ARROW.half, width: high - low, height: ARROW.half * 2 };
}

const middleOf = ({ x, y, width, height }: Rect): Point => [x + width / 2, y + height / 2];

function distanceTo({ pieces }: Pick<Drawn, 'pieces'>, [x, y]: Point): number {
    const toBox = (box: Rect): number => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height));
    return Math.min(
        ...pieces.map((piece) => {
            if (piece.kind === 'arc') return Math.min(toBox(between(piece.enter, piece.corner)), toBox(between(piece.corner, piece.leave)));
            return toBox(piece.axis === 'x' ? between([piece.at, piece.from], [piece.at, piece.to]) : between([piece.from, piece.at], [piece.to, piece.at]));
        }),
    );
}

// box に ×N を置いたときの、重なる相手の重さの合計。0 なら空いている
export function weightAt(box: Rect, { own, texts, lines, frames, taken, arrows = [] }: BadgeAround): number {
    const covered = [...texts, ...taken].filter((rect) => meets(rect, box)).length * WEIGHT.text;
    // 自分の線の、曲がった先に重なる所も避ける
    const crossed = [own, ...lines].filter((line) => crosses(line, box)).length * WEIGHT.line + arrows.filter((rect) => meets(rect, box)).length * WEIGHT.arrow;
    const framed = frames.filter((frame) => crossesFrame(frame, box)).length * WEIGHT.frame;
    const middle = middleOf(box);
    const reach = distanceTo(own, middle) - SAME_POINT;
    const area = grown({ x: middle[0], y: middle[1], width: 0, height: 0 }, reach);
    const isNearOther = lines.some((line) => meets(grown(line.box, SAME_POINT), area) && distanceTo(line, middle) < reach);
    return covered + crossed + framed + (isNearOther ? WEIGHT.near : 0);
}

const isNear = (rect: Rect, area: Rect): boolean => meets(grown(rect, LINE_HALF), area);

// area の近くにある相手だけにする
function aroundOf(area: Rect, { own, texts, lines, frames, taken, arrows = [] }: BadgeAround): BadgeAround {
    const within = (rects: readonly Rect[]): Rect[] => rects.filter((rect) => isNear(rect, area));
    return { own, texts: within(texts), lines: lines.filter(({ box }) => isNear(box, area)), frames: within(frames), taken: within(taken), arrows: within(arrows) };
}

// 候補のうち、重なる相手の重さの合計がいちばん小さいもの。同じなら前のもの
export function lightestOf(boxes: readonly Rect[], around: BadgeAround): { box: Rect; weight: number } | null {
    const [first] = boxes;
    if (!first) return null;
    const margin = Math.max(first.width, first.height);
    const near = aroundOf(grown(boxOfAll(boxes), margin), around);
    let best: { box: Rect; weight: number } | null = null;
    for (const box of boxes) {
        const weight = weightAt(box, near);
        if (!best || weight < best.weight) best = { box, weight };
        if (weight === 0) break;
    }
    return best;
}

function boxOfAll(boxes: readonly Rect[]): Rect {
    const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
    return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

export interface FoldSide {
    // 開閉の丸の真ん中と、そこから縁 (太くした線を含む) まで
    center: Point;
    reach: number;
    // 丸のあるノードの下の辺
    bottom: number;
    // ノードのいる範囲の向き。左から右なら丸は下線の右の端、上から下なら下線の下
    direction: Direction;
    // 線が丸から出ていくか。違えば、離れた所には線がない
    isOnLine: boolean;
    // 先に試す側。-1 は線の上か左、1 は下か右
    side: -1 | 1;
}

// 開閉の丸のそばの、×N を置く候補。先に試す順で、丸のすぐそばの両側、次に線に沿って少しずつ離した所
export function besideFold({ center: [x, y], reach, bottom, direction, isOnLine, side: first }: FoldSide, { width, height }: Size): Rect[] {
    const found: Rect[] = [];
    const add = (left: number, top: number): void => void found.push({ x: left, y: top, width, height });
    const addClose = (left: number, top: number): void => {
        const away = Math.hypot(Math.max(left - x, 0, x - left - width), Math.max(top - y, 0, y - top - height));
        if (away <= FOLD_REACH) add(left, top);
    };
    const sides = [first, -first];
    for (const side of sides) {
        if (direction === 'TB') {
            for (const top of [bottom + 1, y]) for (const gap of FOLD_GAPS) addClose(side > 0 ? x + reach + gap : x - reach - gap - width, top);
            continue;
        }
        for (const lineGap of [LINE_GAP, TIGHT_GAP]) for (const gap of FOLD_GAPS) addClose(x + reach + gap, side > 0 ? y + lineGap : y - lineGap - height);
        addClose(x + 1, side > 0 ? y + reach + LINE_HALF : y - reach - LINE_HALF - height);
    }
    if (!isOnLine) return found;
    for (let far = FOLD_STEP; far <= FOLD_FAR; far += FOLD_STEP) {
        for (const side of sides) {
            if (direction === 'TB') add(side > 0 ? x + LINE_GAP : x - LINE_GAP - width, y + reach + far);
            else add(x + reach + far, side > 0 ? y + LINE_GAP : y - LINE_GAP - height);
        }
    }
    return found;
}

// 線の上の点の、side の側に置いた ×N の矩形の左上
function besideLine([x, y]: Point, axis: Axis, side: -1 | 1, { width, height }: Size, gap = LINE_GAP): Point {
    if (axis === 'y') return [x - width / 2, side < 0 ? y - gap - height : y + gap];
    return [side < 0 ? x - gap - width : x + gap, y - height / 2];
}

// 線の始まりから length の所の、線の上の点と、点の列での場所
function placeOn(run: Run, length: number, points: readonly Point[]): { point: Point; segment: number; ratio: number } {
    const part = run.parts.filter(({ start }) => start <= length).at(-1) ?? (run.parts[0] as LinePiece);
    const along = part.from + Math.sign(part.to - part.from) * (length - part.start);
    const at = run.axis === 'x' ? 1 : 0;
    const [from, to] = [points[part.segment] as Point, points[part.segment + 1] as Point];
    const whole = to[at] - from[at];
    return { point: at === 0 ? [along, run.at] : [run.at, along], segment: part.segment, ratio: whole === 0 ? 0 : (along - from[at]) / whole };
}

// ×N を置く場所。候補は、その線だけが通るまっすぐな所ごとに、真ん中、1/3、2/3 の、線の両側。重なる相手の重さの合計がいちばん小さいもの。
// 同じなら、終わりの線分、長い所、上 (左) の側の順。どこも空いていなければ、細かく分けた所と、線に寄せた所も試し、
// それでも何かに重なるなら、ほかの線と一緒に通る所も、始点の側から試す。まっすぐな所が 1 つもなければ null
export function placeBadge({ alone, size, ...around }: BadgeInput): BadgeSpot | null {
    const { own } = around;
    const runs = runsOf(own.pieces);
    const last = runs.at(-1);
    const placesWithin = (ranges: readonly Range[]): Place[] =>
        runs.flatMap((run) =>
            ranges.flatMap(([low, high]) => {
                const [start, end] = [Math.max(low, run.start), Math.min(high, run.start + run.length)];
                // ×N より短い横の所に置くと、どの線の数か分かりにくい
                return end > start ? [{ run, start, length: end - start, isLast: run === last, isShort: run.axis === 'y' && end - start < size.width }] : [];
            }),
        );
    const shorter = (a: Place, b: Place): number => Number(a.isShort) - Number(b.isShort);
    const all = placesWithin([[0, own.length]]);
    // 始点も行き先も同じ線があると、その線だけが通る所がない
    const mine = placesWithin(alone);
    const places = [...(mine.length > 0 ? mine : all)].sort((a, b) => shorter(a, b) || Number(b.isLast) - Number(a.isLast) || b.length - a.length);
    // 候補はどれも自分の線のそばなので、遠い相手は見ない
    const near = aroundOf(grown(own.box, Math.max(size.width, size.height) * 2 + LINE_GAP), around);
    let best = lightestPlace(places, own.points, size, near);
    // ほかの線のほうが近いだけなら、その線だけが通る所に置く
    if (mine.length === 0 || !best || best.weight <= WEIGHT.near) return best?.spot ?? null;
    for (const place of [...all].sort(shorter)) {
        const found = lightestPlace([place], own.points, size, near);
        if (found && found.weight < best.weight) best = found;
        if (best.weight === 0) break;
    }
    return best.spot;
}

interface Place {
    run: Run;
    // 線の始まりから、置いてよい所の始まりまで
    start: number;
    length: number;
    isLast: boolean;
    isShort: boolean;
}

function lightestPlace(places: readonly Place[], points: readonly Point[], size: Size, near: BadgeAround): { spot: BadgeSpot; weight: number } | null {
    let best: { spot: BadgeSpot; weight: number } | null = null;
    for (const { ratios, gaps } of [{ ratios: RATIOS, gaps: [undefined] }, { ratios: FINE_RATIOS, gaps: [undefined, TIGHT_GAP] }]) {
        for (const gap of gaps) {
            for (const { run, start, length } of places) {
                for (const side of [-1, 1] as const) {
                    for (const ratio of ratios) {
                        const { point, ...place } = placeOn(run, start + length * ratio, points);
                        const [x, y] = besideLine(point, run.axis, side, size, gap);
                        const weight = weightAt({ x, y, ...size }, near);
                        if (best && best.weight <= weight) continue;
                        best = { spot: { x, y, ...place, side, ...(gap === undefined ? {} : { gap }) }, weight };
                        if (weight === 0) return best;
                    }
                }
            }
        }
    }
    return best;
}

// 前に決めた場所の ×N を、伸び縮みした線のそばに置き直す。points は、線分の番号が own と同じ点の列
export function badgeAt(points: readonly Point[], { segment, ratio, side, gap }: BadgePlace, size: Size): Point | null {
    const [from, to, axis] = [points[segment], points[segment + 1], axesOf(points)[segment]];
    if (!from || !to || !axis) return null;
    return besideLine([from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio], axis, side, size, gap);
}
