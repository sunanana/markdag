// 差分の線と、移動のコピーが通る、2 点を結ぶ 1 本の 3 次曲線の計算。DOM に触らない
import type { Rect } from '../../layout/layout';
import type { Direction } from '../../model/model';

export type Point = [number, number];

export interface Curve {
    from: Point;
    c1: Point;
    c2: Point;
    to: Point;
}

// 1 回の移動の長さ (ミリ秒) と、曲線の 1px あたりのミリ秒
const TRAVEL = { min: 1400, max: 3200, perPixel: 5 };
// 曲線を点に分けて調べるときの数
const SAMPLES = 256;

// 端の向きは、左から右なら横、上から下なら縦。両端が同じ向きなら、図の線の曲線と同じ形になる
export function curveBetween(from: Point, fromDirection: Direction, to: Point, toDirection: Direction): Curve {
    const [x, y] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    return {
        from,
        c1: fromDirection === 'TB' ? [from[0], y] : [x, from[1]],
        c2: toDirection === 'TB' ? [to[0], y] : [x, to[1]],
        to,
    };
}

export const curveD = ({ from, c1, c2, to }: Curve): string => `M${from.join()}C${c1.join()} ${c2.join()} ${to.join()}`;

const mix = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// t の所で分けた、前の側と後ろの側
function split({ from, c1, c2, to }: Curve, t: number): [Curve, Curve] {
    const [a, b, c] = [mix(from, c1, t), mix(c1, c2, t), mix(c2, to, t)];
    const [d, e] = [mix(a, b, t), mix(b, c, t)];
    const middle = mix(d, e, t);
    return [
        { from, c1: a, c2: d, to: middle },
        { from: middle, c1: e, c2: c, to },
    ];
}

// 1 本につき何百回も呼ぶので、途中の点を作らずに式で求める
export function pointAt({ from, c1, c2, to }: Curve, t: number): Point {
    const u = 1 - t;
    const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [a * from[0] + b * c1[0] + c * c2[0] + d * to[0], a * from[1] + b * c1[1] + c * c2[1] + d * to[1]];
}

const isInside = ([x, y]: Point, rect: Rect): boolean => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;

// 曲線のうち、start を出てから end に初めて入るまで。箱どうしが付いているか重なっていて、外に出る所がなければ null
export function outsideOf(curve: Curve, start: Rect, end: Rect): Curve | null {
    const at = (index: number): Point => pointAt(curve, index / SAMPLES);
    let last = 0;
    while (last <= SAMPLES && !isInside(at(last), end)) last += 1;
    let first = last;
    while (first >= 0 && !isInside(at(first), start)) first -= 1;
    if (first >= last - 1) return null;
    // 点と点の間の、箱の縁をまたぐ所。inside の側と outside の側の番号から詰める
    const edgeOf = (inside: number, outside: number, rect: Rect): number => {
        let [a, b] = [inside / SAMPLES, outside / SAMPLES];
        for (let step = 0; step < 16; step++) {
            const middle = (a + b) / 2;
            if (isInside(pointAt(curve, middle), rect)) a = middle;
            else b = middle;
        }
        return b;
    };
    const leaving = first < 0 ? 0 : edgeOf(first, first + 1, start);
    const entering = last > SAMPLES ? 1 : edgeOf(last, last - 1, end);
    return split(split(curve, entering)[0], leaving / entering)[1];
}

function lengthsAlong(curve: Curve): { points: Point[]; lengths: number[] } {
    const points = Array.from({ length: SAMPLES + 1 }, (_, index) => pointAt(curve, index / SAMPLES));
    const lengths = [0];
    for (let index = 1; index < points.length; index++) {
        const [[ax, ay], [bx, by]] = [points[index - 1] as Point, points[index] as Point];
        lengths.push((lengths[index - 1] as number) + Math.hypot(bx - ax, by - ay));
    }
    return { points, lengths };
}

export const lengthOf = (curve: Curve): number => lengthsAlong(curve).lengths[SAMPLES] as number;

// 曲線を長さで count 等分する点 (両端を含むので count + 1 個)
export function evenPoints(curve: Curve, count: number): Point[] {
    const { points, lengths } = lengthsAlong(curve);
    const total = lengths[SAMPLES] as number;
    let index = 1;
    return Array.from({ length: count + 1 }, (_, step) => {
        if (step === 0) return curve.from;
        if (step === count) return curve.to;
        const wanted = (total * step) / count;
        while ((lengths[index] as number) < wanted) index += 1;
        const [before, after] = [lengths[index - 1] as number, lengths[index] as number];
        return mix(points[index - 1] as Point, points[index] as Point, after === before ? 0 : (wanted - before) / (after - before));
    });
}

export const travelTime = (length: number): number => Math.min(TRAVEL.max, Math.max(TRAVEL.min, length * TRAVEL.perPixel));
