// 線を描く部品: 重なっている所を 1 本だけが描く計算、破線の属性、色を変える所での分け方、幹
import { describe, expect, test } from 'vitest';
import { rounded, roundedTogether, type Drawn, type Piece, type Point } from '../src/view/edges/polyline';
import { aloneOf, dashOf, sharesOf, type Share, type Strand } from '../src/view/edges/shares';
import { changeAt, trunkPath } from '../src/view/edges/trunk-path';
import { commandsIn, isIn, pointAlong, randomFrom } from './edge-parts-common';

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
const isSamePoint = (a: Point, b: Point): boolean => near(a[0], b[0]) && near(a[1], b[1]);

// drawn のどこが、piece の上の点 point を通るか (線の始まりからの長さ)
function passesOf(drawn: Drawn, piece: Piece, point: Point, into: number): number[] {
    return drawn.pieces.flatMap((other): number[] => {
        if (piece.kind === 'line') {
            if (other.kind !== 'line' || other.axis !== piece.axis || !near(other.at, piece.at)) return [];
            const place = piece.axis === 'x' ? point[1] : point[0];
            const length = (place - other.from) * Math.sign(other.to - other.from);
            return length >= 0 && length <= other.length ? [other.start + length] : [];
        }
        if (other.kind !== 'arc' || !isSamePoint(other.corner, piece.corner)) return [];
        if (isSamePoint(other.enter, piece.enter) && isSamePoint(other.leave, piece.leave)) return [other.start + into];
        return isSamePoint(other.enter, piece.leave) && isSamePoint(other.leave, piece.enter) ? [other.start + other.length - into] : [];
    });
}

// 全部の線の上を 1px ごとに見て、そこを描く線の数が wanted と違う所を集める
function wrongPlaces(strands: Strand[], shares: Map<string, Share>, wanted = 1): string[] {
    const wrong: string[] = [];
    for (const { key, drawn, within } of strands) {
        for (let length = 0.37; length < drawn.length; length += 1) {
            if (within && !isIn(length, [within])) continue;
            const piece = drawn.pieces.filter(({ start }) => start <= length).at(-1) as Piece;
            const point = pointAlong(drawn, length);
            const drawing = strands.filter((other) => passesOf(other.drawn, piece, point, length - piece.start).some((at) => isIn(at, (shares.get(other.key) as Share).ranges)));
            if (drawing.length !== wanted) wrong.push(`${key} の ${length}: ${drawing.map((other) => other.key).join()}`);
        }
    }
    return wrong;
}

// ブラウザと同じ決まりで破線を読み、length の所が見えるかを返す
function isVisible(dash: string | null, length: number): boolean {
    if (dash === null) return true;
    let values = dash.split(' ').map(Number);
    if (values.length % 2 === 1) values = [...values, ...values];
    let rest = length % values.reduce((sum, value) => sum + value, 0);
    for (let index = 0; index < values.length; index++) {
        if (rest < (values[index] as number)) return index % 2 === 0;
        rest -= values[index] as number;
    }
    return false;
}

const strandsOf = (lines: Record<string, Point[]>, ranks: Record<string, number> = {}): Strand[] => {
    const drawn = roundedTogether(Object.values(lines));
    return Object.keys(lines).map((key, index) => ({ key, drawn: drawn[index] as Drawn, rank: ranks[key] ?? 0 }));
};

const FAN: Record<string, Point[]> = {
    上: [[0, 50], [40, 50], [40, 0], [52, 0]],
    中: [[0, 50], [52, 50]],
    下: [[0, 50], [40, 50], [40, 100], [52, 100]],
};
const GATHER: Record<string, Point[]> = {
    a: [[0, 0], [60, 0], [60, 80]],
    b: [[0, 40], [60, 40], [60, 80]],
    c: [[0, 80], [60, 80]],
};
const MIDDLE: Record<string, Point[]> = {
    一: [[0, 0], [30, 0], [30, 60], [200, 60], [200, 0], [260, 0]],
    二: [[0, 120], [60, 120], [60, 60], [150, 60], [150, 120], [260, 120]],
};

describe('重なっている所の持ち主', () => {
    test.each([
        ['同じ始点から 3 本に分かれる形', FAN],
        ['合流 3 本', GATHER],
        ['途中だけ重なる 2 本', MIDDLE],
    ])('%s: どの点も、描く線がちょうど 1 本', (_, lines) => {
        const strands = strandsOf(lines);
        const shares = sharesOf(strands);
        expect(wrongPlaces(strands, shares)).toEqual([]);
        // 破線の属性に直しても、見える所は同じ
        for (const { key, drawn } of strands) {
            const share = shares.get(key) as Share;
            const dash = dashOf(share, drawn);
            for (let length = 0.37; length < drawn.length; length += 1) expect([key, length, isVisible(dash, length)]).toEqual([key, length, isIn(length, share.ranges)]);
        }
    });

    test('rank の大きいほうが、共有している所を全部描く。同じならあとに描く線', () => {
        const strands = strandsOf(FAN, { 上: 5 });
        const shares = sharesOf(strands);
        expect(shares.get('上')).toMatchObject({ isWhole: true });
        expect(wrongPlaces(strands, shares)).toEqual([]);
        // 残りの 2 本では、あとの「下」が、上の弧の始まり (34) から先の、中との共有を持つ
        expect(shares.get('下')?.ranges[0]?.[0]).toBeGreaterThan(34 - 1e-6);
        expect(shares.get('中')?.ranges).toEqual([[34, 52]]);

        expect(sharesOf(strandsOf(FAN)).get('下')).toMatchObject({ isWhole: true });
    });

    test('太さと濃さの違う 2 本でも同じ (どちらが上でも、描く線は 1 本)', () => {
        for (const ranks of [{ 一: 2, 二: 1 }, { 一: 1, 二: 2 }]) {
            const strands = strandsOf(MIDDLE, ranks);
            const shares = sharesOf(strands);
            expect(wrongPlaces(strands, shares)).toEqual([]);
            const [owner, rest] = ranks.一 > ranks.二 ? ['一', '二'] : ['二', '一'];
            expect(shares.get(owner)?.isWhole).toBe(true);
            // 途中の 1 か所だけを描かないので、2 つに分かれる
            expect(shares.get(rest)?.ranges).toHaveLength(2);
        }
    });

    test('まったく同じ 2 本では、片方は何も描かない。矢じりも持ち主だけ', () => {
        const strands = strandsOf({ 前: FAN.上 as Point[], 後: FAN.上 as Point[] });
        const shares = sharesOf(strands);
        expect(shares.get('後')).toMatchObject({ isWhole: true });
        expect(shares.get('前')).toEqual({ ranges: [], isWhole: false });
        expect(dashOf(shares.get('前') as Share, (strands[0] as Strand).drawn)).toMatch(/^0 \d/);
    });

    test('逆の向きに通っても、同じ所は 1 本だけが描く', () => {
        const strands = strandsOf({ 行き: [[0, 0], [40, 0], [40, 60]], 帰り: [[40, 90], [40, 0], [0, 0]] });
        expect(wrongPlaces(strands, sharesOf(strands))).toEqual([]);
        expect(sharesOf(strands).get('行き')?.ranges).toEqual([]);
    });

    test('受け持つ範囲を渡した線は、その中だけを描き、ほかの所の持ち主にならない', () => {
        const [line] = strandsOf({ 線: [[0, 0], [100, 0]] }) as [Strand];
        const strands: Strand[] = [{ ...line, key: '幹', within: [0, 40], rank: 1 }, { ...line, key: '子', within: [40, 100], rank: 2 }];
        const shares = sharesOf(strands);
        expect(shares.get('幹')).toEqual({ ranges: [[0, 40]], isWhole: false });
        expect(shares.get('子')).toEqual({ ranges: [[40, 100]], isWhole: false });
    });

    // 1px ごとに確かめるので重い。種で 4 つに分け、混んでいる機械でも時間切れにならないように上限を延ばす
    test.each([11, 12, 13, 14])('乱数で作った、同じ始点から出る線の束 (50 組、種 %i) でも、どの点もちょうど 1 本', (seed) => {
        const random = randomFrom(seed);
        for (let round = 0; round < 50; round++) {
            const [x, y] = [40, Math.round(random() * 200)];
            const lines: Record<string, Point[]> = {};
            const ranks: Record<string, number> = {};
            const count = 2 + Math.floor(random() * 6);
            for (let index = 0; index < count; index++) {
                const to = random() < 0.2 ? y : Math.round(random() * 40) * 5;
                const turn = random() < 0.7 ? x : 20 + Math.round(random() * 10) * 4;
                lines[index] = to === y ? [[0, y], [120, y]] : [[0, y], [turn, y], [turn, to], [120, to]];
                ranks[index] = Math.floor(random() * 3);
            }
            const strands = strandsOf(lines, ranks);
            expect(wrongPlaces(strands, sharesOf(strands))).toEqual([]);
        }
    }, 30_000);
});

describe('その線だけが通る所', () => {
    test('途中だけ重なる線では、重なりの前と後の 2 つ', () => {
        const strands = strandsOf(MIDDLE);
        const [own] = strands as [Strand];
        const alone = aloneOf('一', strands);
        expect(alone).toHaveLength(2);
        const [before, after] = alone as [[number, number], [number, number]];
        expect(before[0]).toBe(0);
        // 重なるのは、二 の弧のあいだの直線 (x が 66 から 144)
        expect(pointAlong(own.drawn, before[1])).toEqual([66, 60]);
        expect(pointAlong(own.drawn, after[0])).toEqual([144, 60]);
        expect(after[1]).toBeCloseTo(own.drawn.length, 6);
    });

    test('rank が小さくても、その線だけの所は変わらない。同じ線があれば 1 つもない', () => {
        expect(aloneOf('上', strandsOf(FAN, { 上: 1 }))).toEqual(aloneOf('上', strandsOf(FAN, { 上: 9 })));
        expect(aloneOf('前', strandsOf({ 前: FAN.上 as Point[], 後: FAN.上 as Point[] }))).toEqual([]);
        expect(aloneOf('ない', strandsOf(FAN))).toEqual([]);
    });
});

describe('破線の属性', () => {
    test('全部を描く線には付けない。何も描かない線は「0 と、長さ + 1」', () => {
        expect(dashOf({ ranges: [[0, 90]] }, { length: 90 })).toBeNull();
        expect(dashOf({ ranges: [] }, { length: 90 })).toBe('0 91');
        expect(dashOf({ ranges: [] }, { length: 0 })).toBeNull();
    });

    test('始まりを隠す線は「0、隠す長さ、残り + 1」', () => {
        expect(dashOf({ ranges: [[34, 90]] }, { length: 90 })).toBe('0 34 57');
    });

    test('途中を隠す線と、途中だけを見せる線', () => {
        expect(dashOf({ ranges: [[0, 20], [50, 90]] }, { length: 90 })).toBe('20 30 41');
        expect(dashOf({ ranges: [[20, 50]] }, { length: 90 })).toBe('0 20 30 41');
        expect(dashOf({ ranges: [[0, 20]] }, { length: 90 })).toBe('20 71');
    });
});

describe('色を変える所と幹', () => {
    // 親 (0,0) から出て、x = 40 で分かれ、子の左の端 (52) に入る 3 本。真ん中はまっすぐ届く
    const children: Record<string, { points: Point[]; split: { segment: number; length: number } }> = {
        上: { points: [[0, 0], [40, 0], [40, -40], [52, -40]], split: { segment: 1, length: 34 } },
        中: { points: [[0, 0], [52, 0]], split: { segment: 0, length: 40 } },
        下: { points: [[0, 0], [40, 0], [40, 40], [52, 40]], split: { segment: 1, length: 34 } },
    };
    const drawnOf = (key: string): Drawn => rounded((children[key] as { points: Point[] }).points);
    const untilOf = (key: string): number => changeAt(drawnOf(key), (children[key] as { split: { segment: number; length: number } }).split);

    test('曲がって入る子は、子の高さの角の弧の始まり。まっすぐ届く子は、分かれ目の線の所', () => {
        expect(pointAlong(drawnOf('上'), untilOf('上'))).toEqual([40, -34]);
        expect(pointAlong(drawnOf('下'), untilOf('下'))).toEqual([40, 34]);
        expect(pointAlong(drawnOf('中'), untilOf('中'))).toEqual([40, 0]);
    });

    test('線分が短くて半径が縮んだ線でも、弧の始まり', () => {
        const drawn = rounded([[0, 0], [40, 0], [40, 4], [52, 4]]);
        expect(changeAt(drawn, { segment: 1, length: 2 })).toBeCloseTo(drawn.pieces.filter(({ kind }) => kind === 'arc').at(-1)?.start as number, 9);
        // まとまりの中でさらに半径がそろえられて、受け取った所より弧が遠くなった線
        const smaller = rounded([[0, 0], [40, 0], [40, 40], [52, 40]], () => 3);
        expect(pointAlong(smaller, changeAt(smaller, { segment: 1, length: 34 }))).toEqual([40, 37]);
    });

    test('点の列に途中の点があっても、線分の番号と長さから同じ所になる', () => {
        const drawn = rounded([[0, 0], [25, 0], [25, 0], [52, 0]]);
        expect(pointAlong(drawn, changeAt(drawn, { segment: 2, length: 15 }))).toEqual([40, 0]);
        expect(pointAlong(drawn, changeAt(drawn, { segment: 0, length: 10 }))).toEqual([10, 0]);
    });

    test('幹は、始点から色が変わる所までを、子ごとに M から並べた 1 つの d', () => {
        const d = trunkPath(Object.keys(children).map((key) => ({ drawn: drawnOf(key), until: untilOf(key) })));
        expect(d).toBe('M0,0L34,0Q40,0 40,-6L40,-34M0,0L40,0M0,0L34,0Q40,0 40,6L40,34');
        expect(commandsIn(d).filter(({ name }) => name === 'M')).toHaveLength(3);
    });

    test('幹と子の色の側を分けて受け持たせても、どの点もちょうど 1 本', () => {
        const strands = Object.keys(children).flatMap((key): Strand[] => {
            const [drawn, until] = [drawnOf(key), untilOf(key)];
            return [
                { key, drawn, rank: 1, within: [until, drawn.length] },
                { key: `幹 ${key}`, drawn, rank: 2, within: [0, until] },
            ];
        });
        const shares = sharesOf(strands);
        expect(wrongPlaces(strands, shares)).toEqual([]);
        // 持ち主の分だけを並べた幹では、共有している所が 1 回だけ出る
        const d = trunkPath(Object.keys(children).map((key) => ({ drawn: drawnOf(key), until: untilOf(key), ranges: (shares.get(`幹 ${key}`) as Share).ranges })));
        expect(d).toBe('M34,0Q40,0 40,-6L40,-34M34,0L40,0M0,0L34,0Q40,0 40,6L40,34');
        // 子の線は、色が変わる所までを隠す
        const drawn = drawnOf('上');
        expect(dashOf(shares.get('上') as Share, drawn)).toBe(`0 ${Math.round(untilOf('上') * 1000) / 1000} ${Math.round((drawn.length - untilOf('上') + 1) * 1000) / 1000}`);
    });
});
