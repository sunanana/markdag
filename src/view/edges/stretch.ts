// 枝の開け閉めの動きの間、終わったあとの道筋を、動いている途中の矩形に合わせて伸び縮みさせる。道筋は考え直さない。
// 線分ごとに、動かないほうの座標だけをずらし、点は隣り合う線分の交わりとして作るので、斜めの線分はできない。
// 計算だけで、DOM に触らない
import type { Rect } from '../../layout/layout';
import { axisOf, CORNER, gridded, round, SAME_POINT, type Axis, type Point } from './polyline';
import { mapRoutes, type Anchor, type AnchorOn, type PointAnchors, type Route, type Routes, type Side } from './routes';
import type { Split } from './trunk-path';

// anchor の辺の座標の、今のコマと、終わったあとの差。描く細かさの刻みにそろえるので、別々に作った線でも、同じ物に付いた所は同じ数になる
export type ShiftOf = (anchor: Anchor, axis: Axis) => number;

// まっすぐな線に入れる曲がる所の、終わりの点からの長さ (px)
const BEND_BEFORE_END = 24;
// 集約点から出るまっすぐな線に入れる曲がる所の、集約点からの長さ (px)
const BEND_AFTER_HUB = 12;

const indexOf = (axis: Axis): 0 | 1 => (axis === 'x' ? 0 : 1);
const other = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x');
const isSame = (a: number, b: number): boolean => Math.abs(a - b) < SAME_POINT;
const lengthOf = (from: Point, to: Point): number => Math.hypot(to[0] - from[0], to[1] - from[1]);

// 線分ごとの、動かないほうの軸。長さ 0 の線分は隣と直角に交わるものとみなす (線分は横と縦が交互に並ぶ)
export function axesOf(points: readonly Point[]): Axis[] {
    const axes: Array<Axis | null> = points.slice(1).map((to, index) => {
        const from = points[index] as Point;
        return isSame(from[0], to[0]) && isSame(from[1], to[1]) ? null : axisOf(from, to);
    });
    // 初めの長さ 0 の並びは、初めて長さのある線分から逆にたどる
    const first = axes.findIndex((axis) => axis !== null);
    const known = axes[first] ?? 'y';
    let previous = first % 2 === 1 ? known : other(known);
    return axes.map((axis) => (previous = axis ?? other(previous)));
}

// 線分 segment の、始まりから length の所に、直角に交わる長さ 0 の線分を入れる
function withInsert(route: Route, segment: number, length: number, anchor: Anchor | null): Route {
    const [from, to] = [route.points[segment] as Point, route.points[segment + 1] as Point];
    const whole = lengthOf(from, to);
    const ratio = whole === 0 ? 0 : Math.min(1, Math.max(0, length / whole));
    const at = (): Point => [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
    const own = route.anchors[segment] ?? null;
    return {
        ...route,
        points: [...route.points.slice(0, segment + 1), at(), at(), ...route.points.slice(segment + 1)],
        anchors: [...route.anchors.slice(0, segment), own, anchor, own, ...route.anchors.slice(segment + 1)],
        split: route.split && splitAfterInsert(route.split, segment, whole * ratio),
    };
}

function splitAfterInsert(split: Split, segment: number, length: number): Split {
    if (split.segment < segment || (split.segment === segment && split.length < length - SAME_POINT)) return split;
    if (split.segment > segment) return { ...split, segment: split.segment + 2 };
    return split.length <= length + SAME_POINT ? { segment: segment + 1, length: 0 } : { segment: segment + 2, length: split.length - length };
}

// 同じ所を通る線分の anchor。ツリーのまっすぐな線を、兄弟の分かれ目の線と一緒に動かすため
function anchorAt(point: Point, axis: Axis, mates: Iterable<Route>): Anchor | null {
    const [across, along] = [indexOf(axis), indexOf(other(axis))];
    for (const { points, anchors } of mates) {
        const axes = axesOf(points);
        for (let index = 0; index < axes.length; index++) {
            const [from, to, anchor] = [points[index] as Point, points[index + 1] as Point, anchors[index]];
            if (!anchor || axes[index] !== axis || !isSame(from[across], point[across]) || lengthOf(from, to) < SAME_POINT) continue;
            if (Math.min(from[along], to[along]) <= point[along] + SAME_POINT && Math.max(from[along], to[along]) >= point[along] - SAME_POINT) return anchor;
        }
    }
    return null;
}

// 両端が別々のノードと動けるように、曲がらない線に長さ 0 の線分を足す。描いた線の形は変わらない。mates は同じまとまりの線
export function withBend(route: Route, mates: Iterable<Route> = []): Route {
    const [first] = route.points;
    if (!first) return route;
    if (route.points.length === 1) return withBend({ ...route, points: [first, first], anchors: [null] }, mates);
    if (route.points.length > 2) return parted(route);

    const last = route.points[1] as Point;
    const axis = other(axesOf(route.points)[0] as Axis);
    const length = lengthOf(first, last);
    const endAnchor = route.endAnchors[indexOf(axis)];
    if (route.role === 'into') return { ...route, points: [first, last, [...last]], anchors: [route.anchors[0] ?? null, endAnchor] };
    if (route.role === 'out') return withInsert(route, 0, Math.min(BEND_AFTER_HUB, length / 2), route.startAnchors[indexOf(axis)]);
    // 始点から全部が子の色の線 (子が 1 つ) には分かれ目がないので、ほかの線と同じ所で曲げる
    if (route.role === 'tree' && route.split && route.split.length > SAME_POINT) {
        const ratio = length === 0 ? 0 : Math.min(1, route.split.length / length);
        const point: Point = [first[0] + (last[0] - first[0]) * ratio, first[1] + (last[1] - first[1]) * ratio];
        return withInsert(route, 0, route.split.length, anchorAt(point, axis, mates) ?? endAnchor);
    }
    return withInsert(route, 0, Math.max(length / 2, length - BEND_BEFORE_END), endAnchor);
}

// 同じ軸の線分が続く所を、長さ 0 の線分で分ける。別々の物と動くと、間が斜めになるため
function parted(route: Route): Route {
    const axes = axesOf(route.points);
    let result = route;
    for (let index = axes.length - 1; index > 0; index--) {
        if (axes[index] !== axes[index - 1]) continue;
        const point = result.points[index] as Point;
        result = {
            ...result,
            points: [...result.points.slice(0, index + 1), [...point], ...result.points.slice(index + 1)],
            anchors: [...result.anchors.slice(0, index), null, ...result.anchors.slice(index)],
            split: result.split && (result.split.segment >= index ? { ...result.split, segment: result.split.segment + 1 } : result.split),
        };
    }
    return result;
}

// 全部の線に withBend をかける。動きを始めるときに 1 回だけ呼ぶ
export const withBends = (routes: Routes): Routes => mapRoutes(routes, (route) => withBend(route, routes.bundles.get(route.bundle)));

// 1 つの軸の座標の並びを、終わったあとと逆の向きに進まないようにそろえる。逆になった所は、始点の側から順に手前の値へ、
// 次に終わりの側から順に次の値へ合わせるので、その線分の長さが 0 になる。両端は動かさない
function straightened(values: number[], settled: readonly number[]): number[] {
    const result = [...values];
    const isReversed = (index: number): boolean => {
        const wanted = (settled[index + 1] as number) - (settled[index] as number);
        return Math.abs(wanted) >= SAME_POINT && ((result[index + 1] as number) - (result[index] as number)) * wanted < 0;
    };
    for (let index = 1; index < result.length - 1; index++) if (isReversed(index - 1)) result[index] = result[index - 1] as number;
    for (let index = result.length - 2; index > 0; index--) if (isReversed(index)) result[index] = result[index + 1] as number;
    return result;
}

const pointShift = (anchors: PointAnchors, shiftOf: ShiftOf): Point => [anchors[0] ? shiftOf(anchors[0], 'x') : 0, anchors[1] ? shiftOf(anchors[1], 'y') : 0];
const moved = (point: Point, shift: Point): Point => [point[0] + shift[0], point[1] + shift[1]];

// 今のコマの点の列。線分の番号は、withBend をかけた route と同じ
export function stretched(route: Route, shiftOf: ShiftOf): Point[] {
    const { points, anchors } = route;
    if (points.length === 0) return [];
    const axes = axesOf(points);
    // withBend をかけていない線が来ても、斜めにはしない
    if (axes.length < 2 || axes.some((axis, index) => axis === axes[index - 1])) return stretched(withBend(route), shiftOf);
    const [settledStart, settledEnd] = [points[0] as Point, points.at(-1) as Point];
    const [startShift, endShift] = [pointShift(route.startAnchors, shiftOf), pointShift(route.endAnchors, shiftOf)];
    const [start, end] = [moved(settledStart, startShift), moved(settledEnd, endShift)];

    // 動かないほうの座標。軸ごとに、始点、途中の線分、終わりの点の順に並べてそろえる
    const values = axes.map(() => 0);
    for (const axis of ['x', 'y'] as const) {
        const at = indexOf(axis);
        const inner = axes.flatMap((own, index) => (own === axis && index > 0 && index < axes.length - 1 ? [index] : []));
        const settled = inner.map((index) => (points[index] as Point)[at]);
        const shifted = inner.map((index, order) => {
            const place = settled[order] as number;
            const anchor = anchors[index];
            if (anchor) return place + shiftOf(anchor, axis);
            // 一緒に動く物がない線分は、始点と終わりの点の動きを、その間の位置の比で混ぜる
            const span = settledEnd[at] - settledStart[at];
            const ratio = Math.abs(span) < SAME_POINT ? 0.5 : Math.min(1, Math.max(0, (place - settledStart[at]) / span));
            return place + startShift[at] + (endShift[at] - startShift[at]) * ratio;
        });
        const line = straightened([start[at], ...shifted, end[at]], [settledStart[at], ...settled, settledEnd[at]]);
        inner.forEach((index, order) => (values[index] = line[order + 1] as number));
    }
    values[0] = start[indexOf(axes[0] as Axis)];
    values[axes.length - 1] = end[indexOf(axes.at(-1) as Axis)];

    const between = axes.slice(1).map((axis, index): Point => {
        const [before, after] = [values[index] as number, values[index + 1] as number];
        return axis === 'x' ? [after, before] : [before, after];
    });
    return [start, ...between, end];
}

// 伸び縮みした点の列での、色を変える所。角の手前で変える線は、線分の長さが変わっても角の手前のまま。
// 線分が短くなると角の丸めは線分の半分まで縮むので、角の手前までの長さも、線分の半分より短くしない
export function stretchedSplit({ split, points }: Pick<Route, 'split' | 'points'>, now: readonly Point[]): Split | null {
    if (!split) return null;
    const lengthIn = (list: readonly Point[]): number => {
        const [from, to] = [list[split.segment], list[split.segment + 1]];
        return from && to ? lengthOf(from, to) : 0;
    };
    const [whole, length] = [lengthIn(points), lengthIn(now)];
    const rest = whole - split.length;
    const isAtCorner = rest <= CORNER + SAME_POINT && split.segment < points.length - 2;
    return { segment: split.segment, length: isAtCorner ? Math.max(length / 2, length - rest) : Math.min(split.length, length) };
}

const nodeAt = ([x, y]: PointAnchors): number | undefined => [x, y].flatMap((anchor) => (anchor && 'node' in anchor.on ? [anchor.on.node] : []))[0];

// まとまりの線の座標が付いている辺の一覧 (同じ辺は 1 つ)。道筋ごとに 1 回だけ作る
const sidesOf = new WeakMap<readonly Route[], Array<{ anchor: Anchor | null; axis: Axis }>>();

function anchorsOf(members: readonly Route[]): Array<{ anchor: Anchor | null; axis: Axis }> {
    const known = sidesOf.get(members);
    if (known) return known;
    const found = new Map<string, { anchor: Anchor | null; axis: Axis }>();
    const add = (anchor: Anchor | null | undefined, axis: Axis): void => void found.set(JSON.stringify([anchor, axis]), { anchor: anchor ?? null, axis });
    for (const { points, anchors, startAnchors, endAnchors } of members) {
        for (const [x, y] of [startAnchors, endAnchors]) {
            add(x, 'x');
            add(y, 'y');
        }
        // 間の線分で一緒に動く物のないものは、両端の動きから決まる
        axesOf(points).forEach((axis, index) => anchors[index] && add(anchors[index], axis));
    }
    const sides = [...found.values()];
    sidesOf.set(members, sides);
    return sides;
}

// 描く細かさに丸めた線。道筋ごとに 1 回だけ作る
const griddedRoutes = new WeakMap<Route, Route>();

function onGrid(route: Route): Route {
    const known = griddedRoutes.get(route) ?? { ...route, points: gridded(route.points) };
    griddedRoutes.set(route, known);
    return known;
}

// 線の付いている辺が全部同じだけ動いているなら、そのずれ
function commonShift(members: readonly Route[], shiftOf: ShiftOf): Point | null {
    const shift: [number?, number?] = [];
    for (const { anchor, axis } of anchorsOf(members)) {
        const own = anchor ? shiftOf(anchor, axis) : 0;
        const known = (shift[indexOf(axis)] ??= own);
        if (own !== known) return null;
    }
    return [shift[0] ?? 0, shift[1] ?? 0];
}

// 分かれ目の線分 (2 つめ) の、動かないほうの座標を替えた点の列
function turnedAt(points: Point[], at: 0 | 1, value: number): Point[] {
    if (points[1]?.[at] === value && points[2]?.[at] === value) return points;
    return points.map((point, index) => (index === 1 || index === 2 ? (at === 0 ? [value, point[1]] : [point[0], value]) : point));
}

// 全部の線の、今のコマの形。同じノードから出る線の分かれ目が、止まったときに同じ所なら、動く間も 1 本にそろえる。
// 線ごとに別々に抑えると、手前にいる行き先の線だけが始点へ寄って 2 本に見えるので、始点にいちばん近い所を全部で使う。
// entering は、この動きで新しく現れるノード。親の所から出てくるので、前からいる線の分かれ目を引き寄せないように分けてそろえる。
// 止まったときの形から平行に動いただけのまとまりは、ずれ (止まったままなら 0) を shifts に入れる (描く側が、形を作り直さずに済む)
export function stretchedRoutes(routes: Routes, shiftOf: ShiftOf, entering: ReadonlySet<number>): Routes {
    const pointsOf = new Map<Route, Point[]>();
    const shifts = new Map<number, Point>();
    for (const [bundle, members] of routes.bundles) {
        const shift = commonShift(members, shiftOf);
        if (shift) {
            shifts.set(bundle, shift);
            if (shift[0] !== 0 || shift[1] !== 0) for (const route of members) pointsOf.set(route, onGrid(route).points.map((point) => moved(point, shift)));
            continue;
        }
        const turns = new Map<string, { at: 0 | 1; routes: Route[] }>();
        for (const route of members) {
            const now = stretched(onGrid(route), shiftOf);
            pointsOf.set(route, now);
            if (route.role === 'into' || route.role === 'out' || route.points.length < 4) continue;
            const at = indexOf(axesOf(route.points)[1] as Axis);
            const [start, turn] = route.points as [Point, Point];
            // 行き先が始点の後ろにいる線の分かれ目は、始点の後ろにあり、ほかの線と合わせられない
            if (((now[1] as Point)[at] - (now[0] as Point)[at]) * (turn[at] - start[at]) < 0) continue;
            const key = [at, ...start, turn[at]].map((value) => value.toFixed(2)).join() + entering.has(nodeAt(route.endAnchors) ?? 0);
            const known = turns.get(key);
            if (known) known.routes.push(route);
            else turns.set(key, { at, routes: [route] });
        }
        for (const { at, routes: mates } of turns.values()) {
            if (mates.length < 2) continue;
            const values = mates.map((route) => pointsOf.get(route)?.[1]?.[at] as number);
            const start = pointsOf.get(mates[0] as Route)?.[0]?.[at] as number;
            const nearest = values.reduce((a, b) => (Math.abs(b - start) < Math.abs(a - start) ? b : a));
            for (const route of mates) pointsOf.set(route, turnedAt(pointsOf.get(route) ?? [], at, nearest));
        }
    }
    const now = mapRoutes(routes, (route) => {
        const points = pointsOf.get(route);
        return points ? { ...route, points, split: shifts.has(route.bundle) ? route.split : stretchedSplit(route, points) } : route;
    });
    return { ...now, shifts };
}

// 集約点のずれを先に決めた ShiftOf。集まる線の終わりと、出る線の始まりが、いつも同じ点になる。
// 集約点は、進む向きに、集まる線の出口より手前と、行き先の入口より先へは行かせない
export function withHubShifts({ hubs, lines, joins }: Pick<Routes, 'hubs' | 'lines' | 'joins'>, shiftOf: ShiftOf): ShiftOf {
    const shifts = hubs.map(({ point, anchors, inner, outer, into, out }): Point => {
        const sources = into.flatMap((key) => lines.get(key) ?? []);
        const targets = out.flatMap((key) => joins.get(key) ?? []);
        const startOf = ({ points, startAnchors }: Route): Point => moved(points[0] as Point, pointShift(startAnchors, shiftOf));
        const endOf = ({ points, endAnchors }: Route): Point => moved(points.at(-1) as Point, pointShift(endAnchors, shiftOf));
        const now = anchors.map((anchor, at) => {
            if (anchor) return point[at as 0 | 1] + shiftOf(anchor, at === 0 ? 'x' : 'y');
            const moves = sources.map((route) => pointShift(route.startAnchors, shiftOf)[at as 0 | 1]);
            return point[at as 0 | 1] + (moves.length === 0 ? 0 : moves.reduce((sum, move) => sum + move, 0) / moves.length);
        }) as Point;
        const [ahead, onward] = [inner === 'LR' ? 0 : 1, outer === 'LR' ? 0 : 1] as const;
        for (const route of targets) if ((route.points.at(-1) as Point)[onward] >= point[onward]) now[onward] = Math.min(now[onward], endOf(route)[onward]);
        for (const route of sources) if ((route.points[0] as Point)[ahead] <= point[ahead]) now[ahead] = Math.max(now[ahead], startOf(route)[ahead]);
        return [round(now[0] - point[0]), round(now[1] - point[1])];
    });
    return (anchor, axis) => ('join' in anchor.on ? (shifts[anchor.on.join]?.[indexOf(axis)] ?? 0) : shiftOf(anchor, axis));
}

function sideOf({ x, y, width, height }: Rect, side: Side, axis: Axis): number {
    if (side === 'left') return x;
    if (side === 'right') return x + width;
    if (side === 'bottom') return y + height;
    if (side === 'middle') return axis === 'x' ? x + width / 2 : y + height / 2;
    // 題は箱の上からの距離が変わらないので、上の辺と一緒に動く
    return y;
}

// 終わったあとの矩形と今のコマの矩形から、辺ごとのずれを求める。1 コマに 1 つ作り、枠の矩形は 1 回だけ求める
export function shiftsBetween(settledOf: (on: AnchorOn) => Rect | undefined, currentOf: (on: AnchorOn) => Rect | undefined): ShiftOf {
    type Pair = readonly [Rect | undefined, Rect | undefined];
    const pairOf = (on: AnchorOn): Pair => [settledOf(on), currentOf(on)];
    // 枠の矩形は、メンバーの全部から求めるので控える
    const frames = new Map<string, Pair>();
    const framePairOf = (on: AnchorOn, key: string): Pair => {
        const pair = frames.get(key) ?? pairOf(on);
        frames.set(key, pair);
        return pair;
    };
    return ({ on, side }, axis) => {
        const [settled, current] = 'frame' in on ? framePairOf(on, `${on.frame.group}/${on.frame.member}`) : pairOf(on);
        return settled && current ? round(sideOf(current, side, axis) - sideOf(settled, side, axis)) : 0;
    };
}
