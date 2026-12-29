// 線を描く部品の試験で使う、形の読み取りと乱数
import type { Drawn, Point, Range } from '../src/view/edges/polyline';

// 種を固定した乱数 (0 以上 1 未満)
export function randomFrom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = Math.imul(state ^ (state >>> 15), state | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

export interface Command {
    name: string;
    numbers: number[];
}

export function commandsIn(d: string): Command[] {
    return [...d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)].map(([, name, rest]) => ({ name: name as string, numbers: (rest as string).trim().split(/[\s,]+/).filter(Boolean).map(Number) }));
}

const isBetween = (a: Point, b: Point, c: Point): boolean =>
    Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1]) - Math.hypot(c[0] - a[0], c[1] - a[1])) < 1e-9;

// d から、角を丸める前の点の列を読み戻す (弧の制御点が角の点)。一直線の途中の点は除く
export function cornersIn(d: string): Point[] {
    const points: Point[] = [];
    for (const { numbers } of commandsIn(d)) for (let index = 0; index < numbers.length; index += 2) points.push([numbers[index] as number, numbers[index + 1] as number]);
    const result: Point[] = [];
    for (const point of points) {
        while (result.length >= 2 && isBetween(result.at(-2) as Point, result.at(-1) as Point, point)) result.pop();
        const last = result.at(-1);
        if (!last || last[0] !== point[0] || last[1] !== point[1]) result.push(point);
    }
    return result;
}

// 横でも縦でもない線分の数
export const slantedIn = (points: readonly Point[]): number =>
    points.slice(1).filter(([x, y], index) => {
        const [fromX, fromY] = points[index] as Point;
        return Math.abs(x - fromX) > 1e-6 && Math.abs(y - fromY) > 1e-6;
    }).length;

const bezierLength = (radius: number, until: number): number => {
    let length = 0;
    let before: Point = [0, 0];
    for (let step = 1; step <= 400; step++) {
        const t = (until * step) / 400;
        const now: Point = [radius * (2 * t - t * t), radius * t * t];
        length += Math.hypot(now[0] - before[0], now[1] - before[1]);
        before = now;
    }
    return length;
};

// 線の始まりから length の所の点
export function pointAlong(drawn: Drawn, length: number): Point {
    const piece = drawn.pieces.filter(({ start }) => start <= length).at(-1);
    if (!piece) throw new Error('線がない');
    if (piece.kind === 'line') {
        const place = piece.from + Math.sign(piece.to - piece.from) * Math.min(piece.length, length - piece.start);
        return piece.axis === 'x' ? [piece.at, place] : [place, piece.at];
    }
    let [low, high] = [0, 1];
    for (let step = 0; step < 20; step++) {
        const middle = (low + high) / 2;
        if (bezierLength(piece.radius, middle) < length - piece.start) low = middle;
        else high = middle;
    }
    const mix = (a: number, b: number, c: number): number => (1 - low) ** 2 * a + 2 * low * (1 - low) * b + low ** 2 * c;
    return [mix(piece.enter[0], piece.corner[0], piece.leave[0]), mix(piece.enter[1], piece.corner[1], piece.leave[1])];
}

export const isIn = (length: number, ranges: readonly Range[]): boolean => ranges.some(([from, to]) => length >= from && length <= to);
