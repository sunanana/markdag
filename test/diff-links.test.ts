import { describe, expect, test } from 'vitest';
import type { Rect } from '../src/layout/layout';
import { dashStarts, evenPointsOf, lengthOfPath, linkBetween, reachingBoxes, shapeThrough, travelTimeOf } from '../src/view/diff/links';
import type { Point } from '../src/view/edges/polyline';

const box = (x: number, y: number, width = 60, height = 20): Rect => ({ x, y, width, height });
const isUpright = (points: readonly Point[]): boolean => points.every((point, index) => index === 0 || point[0] === points[index - 1]?.[0] || point[1] === points[index - 1]?.[1]);

describe('動いたノードを結ぶ線', () => {
    test('横に離れた箱は、行き先の箱の 27px 手前で縦に曲がる', () => {
        expect(linkBetween(box(0, 0), box(200, 100), 'LR', 3)).toEqual({
            line: [[63, 10], [173, 10], [173, 110], [197, 110]],
            path: [[30, 10], [173, 10], [173, 110], [230, 110]],
        });
    });

    test('左へ戻る箱でも、行き先の箱の手前で曲がる', () => {
        expect(linkBetween(box(200, 100), box(0, 0), 'LR', 3)?.line).toEqual([[197, 110], [87, 110], [87, 10], [63, 10]]);
    });

    test('すき間が 40px より狭ければ、真ん中で曲がる', () => {
        expect(linkBetween(box(0, 0), box(90, 100), 'LR', 3)?.line).toEqual([[63, 10], [75, 10], [75, 110], [87, 110]]);
    });

    test('同じ高さの箱は、まっすぐな 1 本', () => {
        expect(linkBetween(box(0, 0), box(200, 0), 'LR', 3)?.line).toEqual([[63, 10], [197, 10]]);
    });

    test('横に重なって縦に離れた箱は、縦 → 横 → 縦', () => {
        expect(linkBetween(box(0, 0), box(20, 100), 'LR', 3)?.line).toEqual([[30, 23], [30, 73], [50, 73], [50, 97]]);
    });

    test('上から下の図では、縦に離れていれば縦に出る。離れていなければ横に出る', () => {
        expect(linkBetween(box(0, 0), box(200, 100), 'TB', 3)?.line).toEqual([[30, 23], [30, 73], [230, 73], [230, 97]]);
        expect(linkBetween(box(0, 0), box(200, 5), 'TB', 3)?.line).toEqual([[63, 10], [173, 10], [173, 15], [197, 15]]);
    });

    test('重なっている箱と、すき間が余白で埋まる箱には、線を引かない', () => {
        expect(linkBetween(box(0, 0), box(10, 5), 'LR', 3)).toBeNull();
        expect(linkBetween(box(0, 0), box(65, 5), 'LR', 3)).toBeNull();
    });
});

describe('移動のコピーの道', () => {
    const path = linkBetween(box(0, 0), box(200, 100), 'LR', 3)?.path as Point[];

    test('道を長さで等分し、両端は箱の真ん中', () => {
        const points = evenPointsOf(path, 40);
        expect(points).toHaveLength(41);
        expect([points[0], points[40]]).toEqual([[30, 10], [230, 110]]);
        const steps = points.slice(1).map(([x, y], index) => Math.hypot(x - (points[index] as Point)[0], y - (points[index] as Point)[1]));
        // 角の弧の中では、弧の t を長さの割合で代えているぶん (半径 6px で 0.3px まで) ずれる
        for (const step of steps) expect(step).toBeLessThanOrEqual(lengthOfPath(path) / 40 + 0.3);
        expect(steps.filter((step) => Math.abs(step - lengthOfPath(path) / 40) < 0.01).length).toBeGreaterThan(30);
    });

    test('乱数で作った箱の組でも、線は横と縦だけで、箱の中を通らず、道の点は線の上にある', () => {
        let seed = 7;
        const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
        let drawn = 0;
        for (let round = 0; round < 2000; round++) {
            const [from, to] = [box(random() * 300, random() * 300, 20 + random() * 80, 10 + random() * 60), box(random() * 300, random() * 300, 20 + random() * 80, 10 + random() * 60)];
            const link = linkBetween(from, to, random() < 0.5 ? 'LR' : 'TB', 3);
            if (!link) continue;
            drawn += 1;
            expect(isUpright(link.line) && isUpright(link.path)).toBe(true);
            for (const [x, y] of evenPointsOf(link.line, 60)) for (const rect of [from, to]) expect(x > rect.x && x < rect.x + rect.width && y > rect.y && y < rect.y + rect.height).toBe(false);
        }
        expect(drawn).toBeGreaterThan(1000);
    });

    test('時間は 1.4 秒から 3.2 秒の間で、長い道ほど長い', () => {
        expect([0, 400, 5000].map(travelTimeOf)).toEqual([1400, 2000, 3200]);
    });

    test('点のない道と 1 点の道でも落ちない', () => {
        expect(evenPointsOf([], 4)).toEqual([]);
        expect(evenPointsOf([[1, 2]], 2)).toEqual([[1, 2], [1, 2], [1, 2]]);
    });
});

describe('残像の箱の枠まで伸ばした線', () => {
    const shape = shapeThrough([[0, 0], [50, 0], [50, 40], [90, 40]]);

    test('残像でない側だけなら、もとの形のまま', () => {
        expect(reachingBoxes(shape, null, null, 3)).toBe(shape);
    });

    test('終わりは、最後の線分の向きにだけ伸びる。長さも伸びた分だけ増える', () => {
        const reached = reachingBoxes(shape, null, box(100, 25), 3);
        expect(reached.points).toEqual([[0, 0], [50, 0], [50, 40], [97, 40]]);
        expect(reached.d).toBe(shape.d.replace(/L90,40$/, 'L97,40'));
        expect(reached.length).toBeCloseTo(shape.length + 7);
    });

    test('始まりは、箱の出る側の枠から。縦に出る線では縦にだけ動く', () => {
        const upright = shapeThrough([[30, 20], [30, 60], [80, 60], [80, 90]]);
        const reached = reachingBoxes(upright, box(0, 0), box(50, 95), 3);
        expect(reached.points).toEqual([[30, 23], [30, 60], [80, 60], [80, 92]]);
        expect(reached.length).toBeCloseTo(upright.length - 3 + 2);
    });

    test('上へ入る線は、箱の下の枠に合わせる', () => {
        const up = shapeThrough([[0, 100], [30, 100], [30, 40]]);
        expect(reachingBoxes(up, null, box(0, 0), 3).points.at(-1)).toEqual([30, 23]);
    });

    test('同じ所に点が重なっていても、線分の向きは変わらない', () => {
        const straight = shapeThrough([[30, 20], [30, 20], [30, 20], [30, 90]]);
        const reached = reachingBoxes(straight, box(0, 0), box(0, 95), 3);
        expect(reached.d).toBe('M30,23L30,92');
        expect(reached.points).toEqual([[30, 23], [30, 92]]);
    });

    test('角の弧だけで終わる線にも、枠までの線分が付く', () => {
        const bent = { d: 'M0,0L44,0Q50,0 50,6', points: [[0, 0], [50, 0], [50, 6]] as Point[], length: 54 };
        expect(reachingBoxes(bent, null, box(20, 20), 3).d).toBe('M0,0L44,0Q50,0 50,6L50,17');
        const reversed = { d: 'M0,0Q6,0 6,6L6,50', points: [[0, 0], [6, 0], [6, 50]] as Point[], length: 54 };
        expect(reachingBoxes(reversed, box(-70, -10), null, 3).d).toBe('M-7,0L0,0Q6,0 6,6L6,50');
    });
});

describe('終わりで重なる破線', () => {
    const line = (kind: string, points: Point[], period: { period: number | undefined } = { period: 14 }) => ({ kind, ...period, shape: shapeThrough(points) });
    const ending = (length: number, start: number, period: number): number => {
        const phase = (((length + start) % period) + period) % period;
        return Math.min(phase, period - phase);
    };

    test('同じ種類で終わりが同じ線は、終わりで破線の区切りがそろう', () => {
        const lines = [line('flow', [[0, 0], [50, 0], [50, 40], [100, 40]]), line('flow', [[20, 40], [100, 40]]), line('flow', [[0, 90], [70, 90], [70, 40], [100, 40]])];
        const starts = dashStarts(lines);
        lines.forEach(({ shape }, index) => expect(ending(shape.length, starts[index] as number, 14)).toBeCloseTo(0));
    });

    test('終わりが 1 本だけの線、種類の違う線、逆から入る線、周期のない種類は、ずらさない', () => {
        const starts = dashStarts([
            line('flow', [[0, 0], [100, 0]]),
            line('relation', [[13, 0], [100, 0]], { period: 5.1 }),
            line('flow', [[100, 77], [100, 0]]),
            line('move', [[3, 0], [40, 0]], { period: undefined }),
            line('move', [[7, 0], [40, 0]], { period: undefined }),
            { kind: 'flow', period: 14, shape: undefined },
        ]);
        expect(starts).toEqual([0, 0, 0, 0, 0, 0]);
    });
});
