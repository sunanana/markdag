// 線を描く部品: 点の列の掃除、角の丸め、まとまりの中での半径のそろえ、始点と終点だけから作る折れ線
import { describe, expect, test } from 'vitest';
import { cleaned, CORNER, elbow, gridded, partOf, rounded, roundedTogether, shifted, type Drawn, type ElbowEnds, type Point } from '../src/view/edges/polyline';
import { commandsIn, cornersIn, pointAlong, randomFrom, slantedIn } from './edge-parts-common';

const Z: Point[] = [[0, 0], [40, 0], [40, 50], [100, 50]];

describe('点の列の掃除', () => {
    test('続いている同じ点 (差 0.01px 未満) と、一直線の途中の点を除く', () => {
        expect(cleaned([[0, 0], [0, 0], [10, 0], [10.004, 0], [25, 0], [40, 0], [40, 0], [40, 50]])).toEqual([[0, 0], [40, 0], [40, 50]]);
    });

    test('小さな段を除いても、残りは斜めにならない', () => {
        const points = cleaned([[0, 0], [20, 0], [20, 0.006], [50, 0.006], [50, 30]]);
        expect(slantedIn(points)).toBe(0);
        expect(points).toEqual([[0, 0], [50, 0], [50, 30]]);
    });

    test('折り返しの点は、一直線の途中ではないので残す', () => {
        expect(cleaned([[0, 0], [30, 0], [10, 0]])).toEqual([[0, 0], [30, 0], [10, 0]]);
    });

    test('点が 0 個と 1 個', () => {
        expect(cleaned([])).toEqual([]);
        expect(cleaned([[3, 4], [3, 4]])).toEqual([[3, 4]]);
    });
});

describe('角を丸めた線', () => {
    test('点が 0 個と 1 個なら空の d、2 個なら直線 1 本', () => {
        expect(rounded([])).toMatchObject({ d: '', pieces: [], length: 0 });
        expect(rounded([[5, 6]])).toMatchObject({ d: '', pieces: [], length: 0 });
        expect(rounded([[5, 6], [5, 6]])).toMatchObject({ d: '', pieces: [], length: 0 });
        expect(rounded([[5, 6], [25, 6]])).toMatchObject({ d: 'M5,6L25,6', length: 20, box: { x: 5, y: 6, width: 20, height: 0 } });
    });

    test('角は半径 6px で、M、L、Q の絶対座標だけで書く', () => {
        expect(CORNER).toBe(6);
        expect(rounded(Z).d).toBe('M0,0L34,0Q40,0 40,6L40,44Q40,50 46,50L100,50');
    });

    test('線分が短ければ、その半分まで縮める', () => {
        const { pieces, d } = rounded([[0, 0], [40, 0], [40, 3], [100, 3]]);
        expect(pieces.flatMap((piece) => (piece.kind === 'arc' ? [piece.radius] : []))).toEqual([1.5, 1.5]);
        // 3px の線分は 2 つの弧で使い切り、間に直線が残らない
        expect(d).toBe('M0,0L38.5,0Q40,0 40,1.5Q40,3 41.5,3L100,3');
    });

    test('部品の長さと始まりは続いていて、合計が線の長さになる', () => {
        const { pieces, length } = rounded(Z);
        let start = 0;
        for (const piece of pieces) {
            expect(piece.start).toBeCloseTo(start, 9);
            start += piece.length;
        }
        expect(start).toBeCloseTo(length, 9);
        // 直線 34 + 38 + 54 と、半径 6 の弧 2 つ
        expect(length).toBeCloseTo(126 + 2 * 6 * 1.6232252, 6);
    });

    test('部品の segment は、渡した点の列での線分の番号のまま。まっすぐな途中の点では、d は 1 本で部品だけが分かれる', () => {
        const { pieces, d } = rounded([[0, 0], [0, 0], [20, 0], [20, 0], [60, 0], [60, 40]]);
        expect(d).toBe('M0,0L54,0Q60,0 60,6L60,40');
        expect(pieces.map(({ kind, segment }) => [kind, segment])).toEqual([['line', 1], ['line', 3], ['arc', 3], ['line', 4]]);
        expect(pieces[0]).toMatchObject({ axis: 'y', at: 0, from: 0, to: 20 });
        expect(pieces[1]).toMatchObject({ axis: 'y', at: 0, from: 20, to: 54 });
        expect(pieces[3]).toMatchObject({ axis: 'x', at: 60, from: 6, to: 40 });
    });

    test('左や上へ進む線では、from が to より大きい', () => {
        const { pieces, d } = rounded([[100, 80], [20, 80], [20, 0]]);
        expect(d).toBe('M100,80L26,80Q20,80 20,74L20,0');
        expect(pieces[0]).toMatchObject({ from: 100, to: 26 });
        expect(pieces[2]).toMatchObject({ from: 74, to: 0 });
    });

    test('折り返しがあっても落ちず、そこは丸めない', () => {
        expect(rounded([[0, 0], [30, 0], [10, 0], [10, 20]]).d).toBe('M0,0L30,0L16,0Q10,0 10,6L10,20');
    });

    test('数は 0.01px に丸める', () => {
        for (const { numbers } of commandsIn(rounded([[0.12345, 1 / 3], [40.98765, 1 / 3], [40.98765, 77.77777], [90.5, 77.77777]]).d)) {
            for (const value of numbers) expect(Math.abs(value * 100 - Math.round(value * 100))).toBeLessThan(1e-6);
        }
    });

    test('d から読み戻した点の列が、掃除したあとの列と同じ (乱数の折れ線 500 本)', () => {
        const random = randomFrom(20261228);
        for (let round = 0; round < 500; round++) {
            const points: Point[] = [[random() * 500, random() * 500]];
            const count = 1 + Math.floor(random() * 7);
            for (let index = 0; index < count; index++) {
                const [x, y] = points.at(-1) as Point;
                // 0 の線分、短い線分、長い線分、同じ向きの続き、逆戻りを混ぜる
                const step = (random() - 0.4) * [0, 2, 20, 200][Math.floor(random() * 4)]!;
                points.push((random() < 0.5 ? [x + step, y] : [x, y + step]) as Point);
            }
            const wanted = cleaned(points);
            const { d, length, pieces } = rounded(points);
            if (wanted.length < 2) {
                expect(d).toBe('');
                continue;
            }
            const read = cornersIn(d);
            expect(slantedIn(read)).toBe(0);
            expect(d).not.toMatch(/[^MLQ\d.,\-e ]/);
            // 丸めた数で比べる
            expect(read.length).toBe(cornersIn(wanted.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.map((value) => Math.round(value * 100) / 100).join()}`).join('')).length);
            for (const [end, own] of [[read[0], wanted[0]], [read.at(-1), wanted.at(-1)]] as Array<[Point, Point]>) {
                expect(Math.hypot(end[0] - own[0], end[1] - own[1])).toBeLessThan(0.01);
            }
            expect(pieces.reduce((sum, piece) => sum + piece.length, 0)).toBeCloseTo(length, 6);
        }
    });

    test('外接の矩形に、線の全部が入る', () => {
        const drawn = rounded([[10, 20], [40, 20], [40, -30], [5, -30]]);
        expect(drawn.box).toEqual({ x: 5, y: -30, width: 35, height: 50 });
    });
});

describe('まとまりの中で、同じ角の半径をそろえる', () => {
    test('次の線分が 4px の線と 40px の線で、同じ角の弧が同じ', () => {
        const short: Point[] = [[0, 0], [40, 0], [40, 4], [80, 4]];
        const long: Point[] = [[0, 0], [40, 0], [40, 40], [80, 40]];
        const [a, b] = roundedTogether([short, long]) as [Drawn, Drawn];
        const firstArc = ({ pieces }: Drawn) => pieces.find(({ kind }) => kind === 'arc');
        expect(firstArc(a)).toEqual(firstArc(b));
        expect(firstArc(b)).toMatchObject({ radius: 2 });
        // ほかの角は、それぞれの長さで決まる
        expect(b.pieces.flatMap((piece) => (piece.kind === 'arc' ? [piece.radius] : []))).toEqual([2, 6]);
    });

    test('同じ点でも、曲がる向きが違う角はそろえない', () => {
        const down: Point[] = [[0, 0], [40, 0], [40, 4], [80, 4]];
        const up: Point[] = [[0, 0], [40, 0], [40, -40]];
        expect(roundedTogether([down, up])[1]?.d).toBe('M0,0L34,0Q40,0 40,-6L40,-40');
    });
});

// 横と縦が交互の、0.01 刻みの乱数の折れ線。長さ 0 の線分と、まっすぐな途中の点も混ざる
function randomLine(random: () => number): Point[] {
    const step = (): number => Math.round((random() < 0.15 ? 0 : (random() - 0.4) * 120) * 100) / 100;
    const points: Point[] = [[step(), step()]];
    let isAcross = random() < 0.5;
    for (let count = 1 + Math.floor(random() * 6); count > 0; count--) {
        const [x, y] = points.at(-1) as Point;
        const size = step();
        points.push(isAcross ? [Math.round((x + size) * 100) / 100, y] : [x, Math.round((y + size) * 100) / 100]);
        if (random() < 0.8) isAcross = !isAcross;
    }
    return points;
}

describe('作り直さずに済ませる形', () => {
    test('平行に動かした形は、動かした点の列を丸めたものと同じ (乱数の折れ線 500 本)', () => {
        const random = randomFrom(11);
        for (let count = 0; count < 500; count++) {
            const points = randomLine(random);
            const by: Point = [Math.round(random() * 40000) / 100 - 200, Math.round(random() * 40000) / 100 - 200];
            const moved = points.map(([x, y]): Point => [x + by[0], y + by[1]]);
            const [now, wanted] = [shifted(rounded(points), moved, by), rounded(moved)];
            expect(now.d).toBe(wanted.d);
            expect(now.points).toBe(moved);
            expect(now.length).toBeCloseTo(wanted.length, 6);
            expect(now.pieces.map(({ kind, segment }) => [kind, segment])).toEqual(wanted.pieces.map(({ kind, segment }) => [kind, segment]));
            now.pieces.forEach((piece, index) => {
                const other = wanted.pieces[index];
                if (piece.kind === 'line' && other?.kind === 'line') expect([piece.axis, piece.at, piece.from, piece.to]).toEqual([other.axis, other.at, other.from, other.to]);
                if (piece.kind === 'arc' && other?.kind === 'arc') expect([piece.corner, piece.enter, piece.leave, piece.radius]).toEqual([other.corner, other.enter, other.leave, other.radius]);
            });
            for (const key of ['x', 'y', 'width', 'height'] as const) expect(now.box[key]).toBeCloseTo(wanted.box[key], 6);
        }
    });

    test('描く細かさに丸めた点の列は、数が変わらず、描く形も変わらない。0.01px より小さな段はなくなる', () => {
        const points: Point[] = [[0.004, 10], [40.0061, 10], [40.0061, 10.006], [80.123456, 10.006]];
        expect(gridded(points)).toEqual([[0, 10], [40.01, 10], [40.01, 10], [80.12, 10]]);
        expect(rounded(gridded(points)).d).toBe(rounded(points).d);
    });
});

test('倍率を掛けた図では、半径の上限を渡して、角の丸みを線と同じ割合にできる', () => {
    const doubled = Z.map(([x, y]): Point => [x * 2, y * 2]);
    expect(rounded(doubled, () => CORNER * 2).d).toBe('M0,0L68,0Q80,0 80,12L80,88Q80,100 92,100L200,100');
});

describe('線の一部だけの d', () => {
    test('区間ごとに M から始め、弧を含む', () => {
        const drawn = rounded(Z);
        expect(partOf(drawn, [[0, drawn.length]])).toBe(drawn.d);
        expect(partOf(drawn, [[10, 20]])).toBe('M10,0L20,0');
        const corner = 34 + 6 * 1.6232252;
        expect(partOf(drawn, [[30, corner], [corner + 10, corner + 20]])).toBe('M30,0L34,0Q40,0 40,6M40,16L40,26');
        expect(partOf(drawn, [])).toBe('');
    });
});

describe('始点と終点だけから作る折れ線', () => {
    const heading = ([ax, ay]: Point, [bx, by]: Point): string => (ax === bx ? (by > ay ? 'down' : 'up') : bx > ax ? 'right' : 'left');
    const kinds: ElbowEnds[] = (['right', 'down'] as const).flatMap((leave) => (['right', 'down', 'left', 'up'] as const).map((enter) => ({ leave, enter })));

    test('右へ出て右へ入る線は「横、縦、横」。縦の線分は終わりの点の 24px 手前', () => {
        expect(elbow([0, 0], [100, 50], { leave: 'right', enter: 'right' })).toEqual([[0, 0], [76, 0], [76, 50], [100, 50]]);
        expect(elbow([0, 0], [100, 50], { leave: 'right', enter: 'right', before: 40 })).toEqual([[0, 0], [60, 0], [60, 50], [100, 50]]);
    });

    test('下へ出て下へ入る線は「縦、横、縦」', () => {
        expect(elbow([0, 0], [50, 100], { leave: 'down', enter: 'down' })).toEqual([[0, 0], [0, 76], [50, 76], [50, 100]]);
    });

    test('左にいる相手へは、5 つの線分で回って、左から右へ入る', () => {
        const points = elbow([200, 0], [100, 80], { leave: 'right', enter: 'right' });
        expect(points).toEqual([[200, 0], [212, 0], [212, 40], [76, 40], [76, 80], [100, 80]]);
    });

    test('下から上へ入る線は、終わりの点の下へ回ってから上がる', () => {
        expect(elbow([0, 0], [100, 50], { leave: 'right', enter: 'up' })).toEqual([[0, 0], [12, 0], [12, 74], [100, 74], [100, 50]]);
        expect(elbow([0, 0], [100, -50], { leave: 'right', enter: 'up' })).toEqual([[0, 0], [100, 0], [100, -50]]);
        expect(elbow([0, 0], [100, 50], { leave: 'down', enter: 'up' })).toEqual([[0, 0], [0, 74], [100, 74], [100, 50]]);
    });

    test('入る向きを決めない線は、いつも 3 つの線分までで、縦の線分は始点から 12px より手前に来ない', () => {
        expect(elbow([0, 0], [100, 50], { leave: 'right' })).toEqual([[0, 0], [76, 0], [76, 50], [100, 50]]);
        expect(elbow([0, 0], [20, 50], { leave: 'right' })).toEqual([[0, 0], [12, 0], [12, 50], [20, 50]]);
        expect(elbow([0, 0], [-60, 50], { leave: 'right' })).toEqual([[0, 0], [12, 0], [12, 50], [-60, 50]]);
        expect(elbow([0, 0], [50, -60], { leave: 'down' })).toEqual([[0, 0], [0, 12], [50, 12], [50, -60]]);
    });

    test('どの組み合わせでも、斜めの線分がなく、出る向きと入る向きが合う (乱数の終点 1,000 個ずつ)', () => {
        const random = randomFrom(7);
        for (const ends of kinds) {
            for (let round = 0; round < 1000; round++) {
                const to: Point = [Math.round(random() * 400) - 200, Math.round(random() * 400) - 200];
                if (Math.abs(to[0]) < 1 && Math.abs(to[1]) < 1) continue;
                const points = elbow([0, 0], to, ends);
                expect(slantedIn(points)).toBe(0);
                expect(points[0]).toEqual([0, 0]);
                expect(points.at(-1)).toEqual(to);
                expect([ends, to, heading(points[0] as Point, points[1] as Point)]).toEqual([ends, to, ends.leave]);
                expect([ends, to, heading(points.at(-2) as Point, points.at(-1) as Point)]).toEqual([ends, to, ends.enter]);
            }
        }
    });

    test('高さが同じで前にいれば直線 1 本', () => {
        expect(elbow([0, 5], [90, 5], { leave: 'right', enter: 'right' })).toEqual([[0, 5], [90, 5]]);
        expect(elbow([0, 5], [90, 5], { leave: 'right' })).toEqual([[0, 5], [90, 5]]);
    });
});

test('試験の読み取りの確かめ: 線の始まりからの長さで取り出した点が、線の上を順に進む', () => {
    const drawn = rounded(Z);
    expect(pointAlong(drawn, 0)).toEqual([0, 0]);
    expect(pointAlong(drawn, 20)).toEqual([20, 0]);
    expect(pointAlong(drawn, drawn.length)[0]).toBeCloseTo(100, 6);
    const middleOfArc = pointAlong(drawn, 34 + 3 * 1.6232252);
    expect(middleOfArc[0]).toBeCloseTo(38.5, 2);
    expect(middleOfArc[1]).toBeCloseTo(1.5, 2);
});
