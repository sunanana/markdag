// 差分の線と、移動のコピーが通る曲線の計算: 端と向き、箱の外の部分の切り出し、等しい間隔の点、進む時間
import { describe, expect, test } from 'vitest';
import type { Rect } from '../src/layout/layout';
import { curveBetween, curveD, evenPoints, lengthOf, outsideOf, pointAt, travelTime, type Curve, type Point } from '../src/view/diff/curves';

const near = (a: readonly number[], b: readonly number[], within = 0.01): void => a.forEach((value, index) => expect(Math.abs(value - (b[index] as number))).toBeLessThan(within));
const apart = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const inside = ([x, y]: readonly [number, number], { x: left, y: top, width, height }: Rect, margin = 0): boolean =>
    x > left - margin && x < left + width + margin && y > top - margin && y < top + height + margin;
// 曲線の、t の所での進む向き
const headingAt = (curve: Curve, t: number): [number, number] => {
    const [a, b] = [pointAt(curve, Math.max(0, t - 1e-4)), pointAt(curve, Math.min(1, t + 1e-4))];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
};

describe('2 点を結ぶ曲線', () => {
    test('端の向きは、左から右なら横、上から下なら縦。両端で違ってもよい', () => {
        const ends = [
            ['LR', 'LR', [1, 0], [1, 0]],
            ['TB', 'TB', [0, 1], [0, 1]],
            ['LR', 'TB', [1, 0], [0, 1]],
            ['TB', 'LR', [0, 1], [1, 0]],
        ] as const;
        for (const [from, to, leaving, entering] of ends) {
            const curve = curveBetween([10, 20], from, [210, 120], to);
            near(pointAt(curve, 0), [10, 20]);
            near(pointAt(curve, 1), [210, 120]);
            near(headingAt(curve, 0), leaving, 0.02);
            near(headingAt(curve, 1), entering, 0.02);
        }
    });

    test('同じ向きどうしは、図の線と同じ曲線の書き方になる', () => {
        expect(curveD(curveBetween([0, 0], 'LR', [80, 40], 'LR'))).toBe('M0,0C40,0 40,40 80,40');
        expect(curveD(curveBetween([0, 0], 'TB', [80, 40], 'TB'))).toBe('M0,0C0,20 80,20 80,40');
    });
});

describe('箱の外に出ている部分', () => {
    const start: Rect = { x: 0, y: 0, width: 60, height: 20 };
    const end: Rect = { x: 200, y: 100, width: 80, height: 24 };
    const centers: [[number, number], [number, number]] = [
        [30, 10],
        [240, 112],
    ];

    test('初めの箱を出た所から、終わりの箱に入る所まで。もとの曲線の上にあり、進む向きも変わらない', () => {
        for (const [from, to] of [['LR', 'LR'], ['TB', 'TB'], ['LR', 'TB'], ['TB', 'LR']] as const) {
            const whole = curveBetween(centers[0], from, centers[1], to);
            const part = outsideOf(whole, start, end) as Curve;
            const original = Array.from({ length: 2001 }, (_, index) => pointAt(whole, index / 2000));
            for (let t = 0; t <= 1; t += 0.05) {
                const point = pointAt(part, t);
                expect(inside(point, start, -0.05)).toBe(false);
                expect(inside(point, end, -0.05)).toBe(false);
                expect(Math.min(...original.map(([x, y]) => Math.hypot(x - point[0], y - point[1])))).toBeLessThan(0.2);
            }
            // 端は、それぞれの箱の縁の上
            expect(inside(pointAt(part, 0), start, 0.1)).toBe(true);
            expect(inside(pointAt(part, 1), end, 0.1)).toBe(true);
        }
    });

    test('箱どうしが付いているか重なっていれば、線はない', () => {
        const touching: Rect = { x: 0, y: 20, width: 60, height: 20 };
        expect(outsideOf(curveBetween([30, 10], 'LR', [30, 30], 'LR'), start, touching)).toBeNull();
        const covering: Rect = { x: 20, y: 5, width: 80, height: 40 };
        expect(outsideOf(curveBetween([30, 10], 'LR', [60, 25], 'LR'), start, covering)).toBeNull();
    });

    test('真上と真下 (兄弟の並べ替え) では、まっすぐな線になる', () => {
        const below: Rect = { x: 0, y: 90, width: 60, height: 20 };
        const part = outsideOf(curveBetween([30, 10], 'LR', [30, 100], 'LR'), start, below) as Curve;
        near(pointAt(part, 0), [30, 20], 0.1);
        near(pointAt(part, 1), [30, 90], 0.1);
    });
});

describe('コピーの進み方', () => {
    test('点は、両端を含んで、長さで等しい間隔に並ぶ', () => {
        const curve = curveBetween([0, 0], 'LR', [400, 30], 'TB');
        const points = evenPoints(curve, 24);
        expect(points).toHaveLength(25);
        near(points[0] as number[], [0, 0]);
        near(points[24] as number[], [400, 30]);
        // 曲がった所では点の間の直線の距離が短くなるので、曲線の上の長さで測る
        const fine = Array.from({ length: 4001 }, (_, index) => pointAt(curve, index / 4000));
        const lengths = fine.map(() => 0);
        for (let index = 1; index < fine.length; index++) lengths[index] = (lengths[index - 1] as number) + apart(fine[index] as Point, fine[index - 1] as Point);
        const total = lengths[4000] as number;
        expect(Math.abs(lengthOf(curve) - total)).toBeLessThan(0.1);
        points.forEach((point, step) => {
            const distances = fine.map((other) => apart(point, other));
            const nearest = distances.indexOf(Math.min(...distances));
            expect(distances[nearest]).toBeLessThan(0.3);
            expect(Math.abs((lengths[nearest] as number) - (total * step) / 24)).toBeLessThan(0.5);
        });
    });

    test('時間は長さに合わせて伸び、1.4 秒から 3.2 秒に収まる', () => {
        expect(travelTime(0)).toBe(1400);
        expect(travelTime(10)).toBe(1400);
        expect(travelTime(1e6)).toBe(3200);
        const middle = [350, 450, 550].map(travelTime);
        expect(middle).toEqual([...middle].sort((a, b) => a - b));
        expect(new Set(middle).size).toBe(3);
    });
});
