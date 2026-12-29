// 横と縦の線分だけの折れ線。点の列の掃除、角を丸めた線の形、始点と終点だけから作る簡単な折れ線。
// 計算だけで、DOM に触らない
import type { Rect } from '../../layout/layout';

export type Point = [number, number];
// 線分の、動かないほうの軸 ('x' は x が一定の縦の線分)
export type Axis = 'x' | 'y';
// 線の始まりからの長さの範囲
export type Range = [number, number];

// 線の一部。start は線の始まりからの長さ、segment は rounded に渡した点の列での線分の番号 (角の弧では、角へ入るほうの線分)。
// from と to は進む向きのままなので、逆向き (from > to) もある
export type Piece =
    | { kind: 'line'; axis: Axis; at: number; from: number; to: number; start: number; length: number; segment: number }
    | { kind: 'arc'; corner: Point; enter: Point; leave: Point; radius: number; start: number; length: number; segment: number };

export interface Drawn {
    d: string;
    // 渡された点の列。Piece の segment はこの並びの番号なので、重なる点も途中の点も除いていない
    points: readonly Point[];
    pieces: Piece[];
    length: number;
    box: Rect;
}

// 角の半径の上限を角ごとに決める。before と after は、角の前と後の点 (向きだけを見る)
export type RadiusAt = (corner: Point, before: Point, after: Point) => number | undefined;

// 角の丸めの半径 (px)。線分が短ければ、その半分まで縮める
export const CORNER = 6;
// これより近い 2 点は同じ点とみなす。d の数もこの細かさに丸める
export const SAME_POINT = 0.01;
// 直角の角を半径 r の 2 次ベジェ (制御点は角) で丸めた弧の長さの、r に対する比
const ARC_LENGTH = 1.6232252;
// 出口から最初に曲がるまでの、まっすぐな長さ (px)
const LEAVE_STRAIGHT = 12;
// 終わりの点の手前をまっすぐにする長さ (px) と、すき間が狭いときに縮めてよい長さ
const ENTER_STRAIGHT = 24;
export const ENTER_STRAIGHT_MIN = 13;

// 描く細かさ (SAME_POINT) に丸める
export const round = (value: number): number => Math.round(value * 100) / 100;
const roundPoint = ([x, y]: Point): Point => [round(x), round(y)];
const apart = (a: Point, b: Point): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
// 動かないほうの軸。斜めの線分は渡されない (来ても落ちないように、長いほうの向きとみなす)
export const axisOf = (from: Point, to: Point): Axis => (Math.abs(to[0] - from[0]) >= Math.abs(to[1] - from[1]) ? 'y' : 'x');

// 点と、そこで終わる線分の、渡された並びでの番号
interface Stop {
    point: Point;
    segment: number;
}

// 同じ点を除く。除いた小さな段のぶん、続く点を手前の点の高さ (横の位置) にそろえるので、除いても線は斜めにならない
function stopsOf(points: readonly Point[]): Stop[] {
    const stops: Stop[] = [];
    points.forEach(([x, y], index) => {
        const last = stops.at(-1)?.point;
        const point: Point = last ? [Math.abs(x - last[0]) < SAME_POINT ? last[0] : x, Math.abs(y - last[1]) < SAME_POINT ? last[1] : y] : [x, y];
        if (last && point[0] === last[0] && point[1] === last[1]) return;
        stops.push({ point, segment: index - 1 });
    });
    return stops;
}

const isStraight = (a: Point, b: Point, c: Point): boolean =>
    (a[0] === b[0] && b[0] === c[0] && (b[1] - a[1]) * (c[1] - b[1]) > 0) || (a[1] === b[1] && b[1] === c[1] && (b[0] - a[0]) * (c[0] - b[0]) > 0);
const isRightAngle = (a: Point, b: Point, c: Point): boolean => (a[0] === b[0] && b[1] === c[1]) || (a[1] === b[1] && b[0] === c[0]);

// 両端と、曲がる所 (折り返しを含む) の、stops の中の番号
function cornersOf(stops: readonly Stop[]): number[] {
    return stops.flatMap(({ point }, index) => {
        const [before, after] = [stops[index - 1], stops[index + 1]];
        return before && after && isStraight(before.point, point, after.point) ? [] : [index];
    });
}

// 点の列から、同じ点と、一直線の途中の点を除く
export function cleaned(points: readonly Point[]): Point[] {
    const stops = stopsOf(points);
    return cornersOf(stops).map((index) => (stops[index] as Stop).point);
}

// 点の数を変えずに、描く細かさに丸めた点の列。rounded が描く所と同じになる
export function gridded(points: readonly Point[]): Point[] {
    let last: Point | undefined;
    return points.map(([x, y]) => {
        last = last ? [Math.abs(x - last[0]) < SAME_POINT ? last[0] : x, Math.abs(y - last[1]) < SAME_POINT ? last[1] : y] : [x, y];
        return roundPoint(last);
    });
}

// 描く細かさに丸めた線の、点と、曲がる所
interface Outline {
    points: readonly Point[];
    stops: Stop[];
    // 両端と曲がる所の、stops の中の番号と、その点
    corners: number[];
    cornerPoints: Point[];
}

function outlineOf(points: readonly Point[]): Outline {
    const stops = stopsOf(points).map(({ point, segment }) => ({ point: roundPoint(point), segment }));
    const corners = cornersOf(stops);
    return { points, stops, corners, cornerPoints: corners.map((index) => (stops[index] as Stop).point) };
}

// 角から見て other がある側。2 つの側の組が、足した値で見分けられる数にする
const sideOf = (corner: Point, other: Point): number => (other[0] === corner[0] ? (other[1] < corner[1] ? 1 : 2) : other[0] < corner[0] ? 4 : 8);

// 同じ所を通る角の弧に、同じ文字列を返す。どちらの向きに通っても同じ弧なので、向きは分けない
export const cornerKey = (corner: Point, before: Point, after: Point): string => `${corner[0]},${corner[1]},${sideOf(corner, before) + sideOf(corner, after)}`;

// 角の弧が使えるのは、前後の線分の半分まで (隣の角の弧と取り合わない)
function radiusOf(before: Point, corner: Point, after: Point, limit: number): number {
    if (!isRightAngle(before, corner, after)) return 0;
    return Math.max(0, Math.floor(Math.min(limit, apart(before, corner) / 2, apart(corner, after) / 2) * 100 + 1e-6) / 100);
}

// 重ねて描く線どうしで、同じ角の半径をいちばん小さい値にそろえる。そろえないと、次の線分の短い線だけ弧が小さくなり、
// 1 本に見えるはずの角が太る
function radiiOf(outlines: readonly Outline[]): RadiusAt {
    const radii = new Map<string, number>();
    for (const { cornerPoints: corners } of outlines) {
        for (let index = 1; index < corners.length - 1; index++) {
            const [before, corner, after] = [corners[index - 1] as Point, corners[index] as Point, corners[index + 1] as Point];
            const radius = radiusOf(before, corner, after, CORNER);
            const key = cornerKey(corner, before, after);
            radii.set(key, Math.min(radius, radii.get(key) ?? radius));
        }
    }
    return (corner, before, after) => radii.get(cornerKey(corner, before, after));
}

const EMPTY_BOX: Rect = { x: 0, y: 0, width: 0, height: 0 };

function boxOf(points: readonly Point[]): Rect {
    if (points.length === 0) return EMPTY_BOX;
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

// from から to へ distance 進んだ点
function toward(from: Point, to: Point, distance: number): Point {
    const length = apart(from, to);
    return length === 0 ? from : [round(from[0] + ((to[0] - from[0]) / length) * distance), round(from[1] + ((to[1] - from[1]) / length) * distance)];
}

// 角を丸めた線。d は M、L、Q の絶対座標だけで、pieces の長さは d と同じ丸めた座標から求める (破線の長さが d とずれないように)。
// radiusAt を渡すと、半径の上限がその値になる
export const rounded = (points: readonly Point[], radiusAt?: RadiusAt): Drawn => drawnOf(outlineOf(points), radiusAt);

// 重ねて描く線の全部を、同じ角の半径をそろえて丸める
export function roundedTogether(lines: ReadonlyArray<readonly Point[]>): Drawn[] {
    const outlines = lines.map(outlineOf);
    const radiusAt = radiiOf(outlines);
    return outlines.map((outline) => drawnOf(outline, radiusAt));
}

function drawnOf({ points, stops, corners, cornerPoints }: Outline, radiusAt?: RadiusAt): Drawn {
    const box = boxOf(cornerPoints);
    const [first] = cornerPoints;
    if (!first || cornerPoints.length < 2) return { d: '', points, pieces: [], length: 0, box };

    const pieces: Piece[] = [];
    const commands = [`M${first.join()}`];
    let length = 0;
    let entered = 0;
    for (let index = 1; index < cornerPoints.length; index++) {
        const [from, to, next] = [cornerPoints[index - 1] as Point, cornerPoints[index] as Point, cornerPoints[index + 1]];
        const radius = next ? radiusOf(from, to, next, radiusAt?.(to, from, next) ?? CORNER) : 0;
        const [low, high] = [entered, apart(from, to) - radius];
        const axis = axisOf(from, to);
        // まっすぐな一続きは、渡された線分ごとの部品に分ける (d では 1 本の L)
        for (let stop = (corners[index - 1] as number) + 1; stop <= (corners[index] as number); stop++) {
            const [start, end] = [Math.max(low, apart(from, (stops[stop - 1] as Stop).point)), Math.min(high, apart(from, (stops[stop] as Stop).point))];
            if (end - start < SAME_POINT / 2) continue;
            const [a, b] = [toward(from, to, start), toward(from, to, end)];
            const moving = axis === 'x' ? 1 : 0;
            pieces.push({ kind: 'line', axis, at: from[1 - moving] as number, from: a[moving], to: b[moving], start: length, length: end - start, segment: (stops[stop] as Stop).segment });
            length += end - start;
        }
        const enter = toward(from, to, high);
        if (high - low >= SAME_POINT / 2) commands.push(`L${enter.join()}`);
        if (next && radius > 0) {
            const leave = toward(to, next, radius);
            pieces.push({ kind: 'arc', corner: to, enter, leave, radius, start: length, length: radius * ARC_LENGTH, segment: (stops[corners[index] as number] as Stop).segment });
            commands.push(`Q${to.join()} ${leave.join()}`);
            length += radius * ARC_LENGTH;
        }
        entered = radius;
    }
    return { d: commands.join(''), points, pieces, length, box };
}

// 線の全部を平行に動かした形。points は動かしたあとの点の列。長さと、角の半径と、部品の番号は変わらない
export function shifted({ pieces, length, box }: Drawn, points: readonly Point[], [dx, dy]: Point): Drawn {
    const at = ([x, y]: Point): Point => [round(x + dx), round(y + dy)];
    const [first] = points;
    if (!first || pieces.length === 0) return { d: '', points, pieces: [], length, box: { ...box, x: round(box.x + dx), y: round(box.y + dy) } };
    let d = `M${round(first[0])},${round(first[1])}`;
    const moved = pieces.map((piece, index): Piece => {
        if (piece.kind === 'arc') {
            const [corner, enter, leave] = [at(piece.corner), at(piece.enter), at(piece.leave)];
            d += `Q${corner[0]},${corner[1]} ${leave[0]},${leave[1]}`;
            return { ...piece, corner, enter, leave };
        }
        const [across, along] = piece.axis === 'x' ? [dx, dy] : [dy, dx];
        const now = { ...piece, at: round(piece.at + across), from: round(piece.from + along), to: round(piece.to + along) };
        const next = pieces[index + 1];
        const goesOn = next?.kind === 'line' && next.axis === piece.axis && next.at === piece.at && (next.to - next.from) * (piece.to - piece.from) > 0;
        if (!goesOn) d += piece.axis === 'x' ? `L${now.at},${now.to}` : `L${now.to},${now.at}`;
        return now;
    });
    return { d, points, pieces: moved, length, box: { ...box, x: round(box.x + dx), y: round(box.y + dy) } };
}

// 線のうち、ranges の所だけの d。弧は途中で切らず、真ん中が入っていれば全部を描く
export function partOf(drawn: Drawn, ranges: readonly Range[]): string {
    const commands: string[] = [];
    for (const [low, high] of ranges) {
        let isOpen = false;
        const open = (point: Point): void => {
            if (!isOpen) commands.push(`M${point.join()}`);
            isOpen = true;
        };
        for (const piece of drawn.pieces) {
            const end = piece.start + piece.length;
            if (piece.kind === 'arc') {
                const middle = (piece.start + end) / 2;
                if (middle < low || middle > high) continue;
                open(piece.enter);
                commands.push(`Q${piece.corner.join()} ${piece.leave.join()}`);
                continue;
            }
            const [from, to] = [Math.max(low, piece.start), Math.min(high, end)];
            if (to - from < SAME_POINT / 2) continue;
            const pointAt = (length: number): Point => {
                const along = round(piece.from + Math.sign(piece.to - piece.from) * (length - piece.start));
                return piece.axis === 'x' ? [piece.at, along] : [along, piece.at];
            };
            open(pointAt(from));
            commands.push(`L${pointAt(to).join()}`);
        }
    }
    return commands.join('');
}

export interface ElbowEnds {
    leave: 'right' | 'down';
    // 終わりの点へ入るときに進む向き。省いたら決めない (3 つの線分だけで着く)
    enter?: 'right' | 'down' | 'left' | 'up';
    // 終わりの点の手前をまっすぐにする長さ
    before?: number;
}

const swap = ([x, y]: Point): Point => [y, x];

// 始点と終点だけから作る折れ線。ノードや枠を避けない。返すのは横と縦の線分だけで、出る向きは leave、入る向きは enter
export function elbow(from: Point, to: Point, { leave, enter, before = ENTER_STRAIGHT }: ElbowEnds): Point[] {
    if (leave === 'right') return cleaned([from, ...elbowTurns(from, to, enter === 'right' ? 'ahead' : enter === 'left' ? 'back' : enter === 'down' ? 'across' : enter === 'up' ? 'acrossBack' : null, before), to]);
    // 下へ出る線は、横と縦を入れ替えて、右へ出る線と同じに作る。左へ入る線は、入れ替えると上へ入る線になり、上へ入る線は左へ入る線になる
    const turns = elbowTurns(swap(from), swap(to), enter === 'down' ? 'ahead' : enter === 'right' ? 'across' : enter === 'left' ? 'acrossBack' : enter === 'up' ? 'back' : null, before);
    return cleaned([from, ...turns.map(swap), to]);
}

// 右へ出る線の、途中の曲がる所。entry は終わりの点へ入る向き: ahead は右、back は左、across は下、acrossBack は上
function elbowTurns([x0, y0]: Point, [x1, y1]: Point, entry: 'ahead' | 'back' | 'across' | 'acrossBack' | null, before: number): Point[] {
    const out = x0 + LEAVE_STRAIGHT;
    const between = (x: number): Point[] => [
        [x, y0],
        [x, y1],
    ];
    if (entry === null) return between(Math.max(x1 - before, out));
    // すき間が狭ければ、終わりの手前を短くし、それでも足りなければ真ん中で曲がる
    const shortest = Math.min(before, ENTER_STRAIGHT_MIN);
    if (entry === 'ahead' && x1 - x0 >= shortest) return between(Math.max(x1 - before, Math.min(out, (x0 + x1) / 2)));
    if (entry === 'back' && y1 !== y0) return between(Math.max(x1 + before, out));
    if (entry === 'ahead' || entry === 'back') {
        // 終わりの点の後ろへ回る。高さが近ければ、間を通れないので下を回る
        const x = entry === 'ahead' ? x1 - before : x1 + before === out ? out + LEAVE_STRAIGHT : x1 + before;
        const y = Math.abs(y1 - y0) >= LEAVE_STRAIGHT * 2 ? (y0 + y1) / 2 : Math.max(y0, y1) + ENTER_STRAIGHT;
        return [
            [out, y0],
            [out, y],
            [x, y],
            [x, y1],
        ];
    }
    const sign = entry === 'across' ? 1 : -1;
    if (x1 >= out && sign * (y1 - y0) >= shortest) return [[x1, y0]];
    const y = y1 - sign * before;
    return [
        [out, y0],
        [out, y],
        [x1, y],
    ];
}
