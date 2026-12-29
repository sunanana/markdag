// 描いた線の要素から、画面に見えている所を読み取る。形は d から、見える所は stroke-dasharray から、ブラウザと同じ決まりで読む
import type { Point, Range } from '../src/view/edges/polyline';
import { commandsIn, isIn } from './edge-parts-common';

// 線を分けた 1 つ。start と length は、線の始まりからの長さで数える
export type StrokePiece = { start: number; length: number } & ({ kind: 'line'; from: Point; to: Point } | { kind: 'arc'; enter: Point; corner: Point; leave: Point });

const apart = (a: Point, b: Point): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

// 直角の角を半径 radius で丸めた、2 次のベジェの長さ
const ARC_STEPS = 200;
const ARC_LENGTH = (() => {
    const at = (step: number): Point => [1 - (1 - step / ARC_STEPS) ** 2, (step / ARC_STEPS) ** 2];
    return Array.from({ length: ARC_STEPS }, (_, step) => apart(at(step), at(step + 1))).reduce((sum, length) => sum + length, 0);
})();

export function piecesIn(d: string): StrokePiece[] {
    const pieces: StrokePiece[] = [];
    let [now, start]: [Point, number] = [[0, 0], 0];
    for (const { name, numbers } of commandsIn(d)) {
        const points = Array.from({ length: numbers.length / 2 }, (_, index): Point => [numbers[index * 2] as number, numbers[index * 2 + 1] as number]);
        const to = points.at(-1) as Point;
        if (name === 'L') pieces.push({ kind: 'line', from: now, to, start, length: apart(now, to) });
        else if (name === 'Q') pieces.push({ kind: 'arc', enter: now, corner: points[0] as Point, leave: to, start, length: ARC_LENGTH * apart(now, points[0] as Point) });
        else if (name !== 'M') throw new Error(`読めない命令 ${name}: ${d}`);
        start += name === 'M' ? 0 : (pieces.at(-1) as StrokePiece).length;
        now = to;
    }
    return pieces;
}

const known = new Map<string, Range[]>();
// 破線の属性で見える区間 (長さは見える、見えないの順に並び、終わったら始めから繰り返す)
export function shownRanges(dashes: string): Range[] {
    const found = known.get(dashes);
    if (found) return found;
    const values = dashes.split(/[\s,]+/).map(Number);
    const ranges: Range[] = [];
    for (let index = 0, from = 0; from < 5000; index++) {
        const length = values[index % values.length] as number;
        if (index % 2 === 0 && length > 0) ranges.push([from, from + length]);
        from += length;
    }
    known.set(dashes, ranges);
    return ranges;
}

// 区間の中か。端から slack px より近い所は、属性に書く桁の丸めで決まらないので null
export const within = (length: number, ranges: readonly Range[], slack = 0.002): boolean | null => (ranges.some((range) => range.some((edge) => Math.abs(length - edge) < slack)) ? null : isIn(length, ranges));

const GAP = 0.02;
const isSame = (a: Point, b: Point): boolean => Math.abs(a[0] - b[0]) < GAP && Math.abs(a[1] - b[1]) < GAP;

// pieces の線が、部品 piece の始まりから into の所を通るときの、その線の始まりからの長さ。同じ所を通っていなければ空 (直角に横切るだけの線も空)
export function passesOf(pieces: readonly StrokePiece[], piece: StrokePiece, into: number): number[] {
    return pieces.flatMap((own): number[] => {
        if (piece.kind === 'arc') {
            if (own.kind !== 'arc' || !isSame(own.corner, piece.corner)) return [];
            if (isSame(own.enter, piece.enter) && isSame(own.leave, piece.leave)) return [own.start + into];
            return isSame(own.enter, piece.leave) && isSame(own.leave, piece.enter) ? [own.start + own.length - into] : [];
        }
        if (own.kind !== 'line' || own.length === 0 || piece.length === 0) return [];
        const [across, along] = piece.from[0] === piece.to[0] ? ([0, 1] as const) : ([1, 0] as const);
        if (own.from[across] !== own.to[across] || Math.abs(own.from[across] - piece.from[across]) > GAP) return [];
        const place = piece.from[along] + Math.sign(piece.to[along] - piece.from[along]) * into;
        const length = (place - own.from[along]) * Math.sign(own.to[along] - own.from[along]);
        return length >= 0 && length <= own.length ? [own.start + length] : [];
    });
}

export interface StrokePlace {
    piece: StrokePiece;
    into: number;
    // 線の始まりからの長さ
    at: number;
}
// 線の上の、およそ step px ごとの所。どの部品にも 1 つはある
export const placesOn = (pieces: readonly StrokePiece[], step: number): StrokePlace[] =>
    pieces.flatMap((piece) => {
        const count = Math.max(1, Math.ceil(piece.length / step));
        return Array.from({ length: count }, (_, index) => {
            const into = ((index + 0.43) / count) * piece.length;
            return { piece, into, at: piece.start + into };
        });
    });

// 部品の始まりから into の所の、図の座標。弧の中は、入る側と出る側を直線で結んだ所とみなす
export function pointOn({ piece, into }: StrokePlace): Point {
    const [from, to] = piece.kind === 'line' ? [piece.from, piece.to] : [piece.enter, piece.leave];
    const ratio = piece.length === 0 ? 0 : into / piece.length;
    return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
}
