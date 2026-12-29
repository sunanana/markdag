// 線を描く部品: 点にいちばん近い線を選ぶ
import { describe, expect, test } from 'vitest';
import { nearestLine } from '../src/view/edges/pick';
import { rounded, type Point } from '../src/view/edges/polyline';

const REACH = 8;
const linesOf = (lines: Record<string, Point[]>) => Object.entries(lines).map(([key, points]) => ({ key, drawn: rounded(points) }));
// 同じ始点から出て、x = 40 で 3 つに分かれる線
const FAN = linesOf({ 上: [[0, 50], [40, 50], [40, 0], [100, 0]], 中: [[0, 50], [100, 50]], 下: [[0, 50], [40, 50], [40, 100], [100, 100]] });

describe('いちばん近い線', () => {
    test('共有している所では、あとに描いた線', () => {
        expect(nearestLine([20, 50], FAN, REACH)).toBe('下');
        expect(nearestLine([20, 53], FAN, REACH)).toBe('下');
        // 並びを替えると、いちばん上の線も替わる
        expect(nearestLine([20, 50], [...FAN].reverse(), REACH)).toBe('上');
    });

    test('枝分かれした先では、その線', () => {
        expect(nearestLine([80, 0], FAN, REACH)).toBe('上');
        expect(nearestLine([80, 50], FAN, REACH)).toBe('中');
        expect(nearestLine([80, 100], FAN, REACH)).toBe('下');
        expect(nearestLine([40, 20], FAN, REACH)).toBe('上');
    });

    test('届く長さより 1px 離れたら null。届く長さちょうどなら選ぶ', () => {
        expect(nearestLine([80, 9], FAN, REACH)).toBeNull();
        expect(nearestLine([80, 8], FAN, REACH)).toBe('上');
        expect(nearestLine([109, 50], FAN, REACH)).toBeNull();
        expect(nearestLine([80, 50], [], REACH)).toBeNull();
    });

    test('10px しか離れていない 2 本では、近いほう', () => {
        const lines = linesOf({ 左: [[0, 0], [0, 100]], 右: [[10, 0], [10, 100]] });
        expect(nearestLine([4, 50], lines, REACH)).toBe('左');
        expect(nearestLine([6, 50], lines, REACH)).toBe('右');
        expect(nearestLine([5.2, 50], lines, REACH)).toBe('右');
        // 差が 0.5px 未満なら同じ近さとみなし、あとに描いた線
        expect(nearestLine([4.8, 50], lines, REACH)).toBe('右');
        expect(nearestLine([4.7, 50], lines, REACH)).toBe('左');
    });

    test('角の丸みの所でも、同じ角を通る線は同じ近さとみなす', () => {
        const lines = linesOf({ 曲がる: [[0, 0], [40, 0], [40, 40]], まっすぐ: [[0, 0], [80, 0]] });
        expect(nearestLine([40, 0], lines, REACH)).toBe('まっすぐ');
        expect(nearestLine([40, 0], [...lines].reverse(), REACH)).toBe('曲がる');
    });

    test('長さのない線は選ばない', () => {
        expect(nearestLine([0, 0], linesOf({ 点: [[0, 0], [0, 0]] }), REACH)).toBeNull();
    });
});
