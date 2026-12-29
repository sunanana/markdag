// 線を描く部品: ×N を置く場所
import { describe, expect, test } from 'vitest';
import type { Rect } from '../src/layout/layout';
import { arrowOf, badgeAt, besideFold, lightestOf, placeBadge, weightAt, type BadgeInput, type BadgeSpot, type FoldSide } from '../src/view/edges/badges';
import { rounded, type Point } from '../src/view/edges/polyline';
import { aloneOf } from '../src/view/edges/shares';

const SIZE = { width: 16, height: 12 };
// 横 100、縦 80、横 60
const POINTS: Point[] = [[0, 0], [100, 0], [100, 80], [160, 80]];
const own = rounded(POINTS);
const input = (more: Partial<BadgeInput> = {}): BadgeInput => ({ own, alone: [[0, own.length]], size: SIZE, texts: [], lines: [], frames: [], taken: [], ...more });
const boxOf = ({ x, y }: BadgeSpot): Rect => ({ x, y, ...SIZE });
const meets = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const place = (more: Partial<BadgeInput> = {}): BadgeSpot => placeBadge(input(more)) as BadgeSpot;

describe('×N を置く場所', () => {
    test('じゃまな物がなければ、矢印の手前の線分の真ん中の上。線との間は 4px', () => {
        // 最後の線分の直線は、角の丸めのあとの x = 106 から 160
        expect(place()).toEqual({ x: 133 - 8, y: 80 - 4 - 12, segment: 2, ratio: (133 - 100) / 60, side: -1 });
    });

    test('ノードやラベルがあれば、線の反対側か、ほかの所', () => {
        const above: Rect = { x: 100, y: 60, width: 60, height: 18 };
        const spot = place({ texts: [above] });
        expect(meets(boxOf(spot), above)).toBe(false);
        expect(spot).toMatchObject({ segment: 2, side: 1, y: 84 });
        // 上も下もふさがれば、ほかの線分
        const both = place({ texts: [above, { x: 100, y: 82, width: 60, height: 20 }] });
        expect(both.segment).not.toBe(2);
    });

    test('もう置いた ×N とは重ねない', () => {
        const first = place();
        const second = place({ taken: [boxOf(first)] });
        expect(meets(boxOf(first), boxOf(second))).toBe(false);
    });

    test('ほかの線と、枠の辺を避ける。枠の中に収まるのはよい', () => {
        const other = rounded([[133, 0], [133, 200]]);
        const beside = boxOf(place({ lines: [other] }));
        expect(beside.x >= 134 || beside.x + SIZE.width <= 132).toBe(true);
        const edge: Rect = { x: 90, y: 70, width: 200, height: 200 };
        expect(place({ frames: [edge] })).toMatchObject({ segment: 2, side: 1 });
        expect(place({ frames: [{ x: -50, y: -50, width: 400, height: 400 }] })).toEqual(place());
    });

    test('自分の線の、折り返した先にも重ねない', () => {
        const drawn = rounded([[0, 0], [100, 0], [100, 14], [-50, 14]]);
        expect(place({ own: drawn, alone: [[0, drawn.length]] })).toMatchObject({ segment: 2, side: 1 });
    });

    test('どこも空いていなければ、重さの合計が小さい所 (文字 100、線 10、枠の辺 3)', () => {
        const aroundFirst: Rect = { x: -100, y: -100, width: 500, height: 120 };
        const wall = rounded([[-50, 69], [300, 69]]);
        const floor = rounded([[-50, 90], [300, 90]]);
        // 最後の線分は、上も下も線に当たる。初めの線分は文字、縦の線分の左右は空いている
        expect(place({ texts: [aroundFirst], lines: [wall, floor] }).segment).toBe(1);
        // 縦の左右もふさがると、線 1 本 (10) のほうが文字 (100) より軽い
        const spot = place({ texts: [{ x: -100, y: -100, width: 500, height: 165 }], lines: [wall, floor] });
        expect(spot).toMatchObject({ segment: 2, side: 1 });
    });

    test('その線だけが通る所に置く。なければ全体で探す', () => {
        const mate = rounded([[0, 0], [100, 0], [100, 40], [160, 40]]);
        const strands = [{ key: '自分', drawn: own }, { key: '相手', drawn: mate }];
        const alone = aloneOf('自分', strands);
        const spot = place({ alone, texts: [{ x: 100, y: 50, width: 70, height: 60 }] });
        // 最後の線分がふさがっていれば、共有していない縦の線分 (y が 40 より下)
        expect(spot.segment).toBe(1);
        expect(spot.y + SIZE.height / 2).toBeGreaterThan(40);
        expect(placeBadge(input({ alone: [] }))).toEqual(place());
    });

    test('×N の幅より短い横の線分は、あとに回す', () => {
        const drawn = rounded([[0, 0], [100, 0], [100, 80], [112, 80]]);
        expect(place({ own: drawn, alone: [[0, drawn.length]] }).segment).toBe(0);
    });

    test('縦の線では、左、右の順。上から下の線でも置ける', () => {
        const drawn = rounded([[50, 0], [50, 100]]);
        expect(place({ own: drawn, alone: [[0, 100]] })).toEqual({ x: 50 - 4 - 16, y: 44, segment: 0, ratio: 0.5, side: -1 });
        expect(place({ own: drawn, alone: [[0, 100]], texts: [{ x: 0, y: 0, width: 48, height: 100 }] })).toMatchObject({ x: 54, side: 1 });
    });

    test('長さのない線では null', () => {
        const drawn = rounded([[5, 5]]);
        expect(placeBadge(input({ own: drawn, alone: [] }))).toBeNull();
    });
});

describe('空いている所が少ないとき', () => {
    test('矢じりには重ねない', () => {
        const drawn = rounded([[0, 0], [60, 0]]);
        const arrow = arrowOf(drawn) as Rect;
        expect(arrow.x).toBeCloseTo(50.2, 6);
        expect(arrow).toMatchObject({ y: -5.6, height: 11.2 });
        const spot = place({ own: drawn, alone: [[30, 60]], arrows: [arrow] });
        expect(meets(boxOf(spot), arrow)).toBe(false);
    });

    test('縦の線の矢じりは縦に長さを取る。角で終わる線にはない', () => {
        const down = arrowOf(rounded([[5, 0], [5, 40]])) as Rect;
        expect(down.y).toBeCloseTo(30.2, 6);
        expect(down.y + down.height).toBeCloseTo(41.4, 6);
        expect(down).toMatchObject({ width: 11.2 });
        expect(arrowOf(rounded([[5, 5]]))).toBeNull();
    });

    test('ほかの線のほうが近い所は、空いている所があれば選ばない', () => {
        // 最後の線分の上、線から 18 の所を別の線が通る。真ん中は、自分の線まで 10、別の線まで 8
        const above = rounded([[-50, 62], [300, 62]]);
        const spot = place({ lines: [above] });
        expect(spot).toMatchObject({ segment: 2, side: 1 });
    });

    test('その線だけが通る所は、ほかの線のほうが近くても、一緒に通る所より先に選ぶ', () => {
        const points: Point[] = [[0, 0], [100, 0], [100, 60], [160, 60]];
        const drawn = rounded(points);
        const mate = rounded([[0, 0], [100, 0], [100, 120], [160, 120]]);
        // 最後の線分の、上と下のどちらでも、×N はほかの線のほうに近い
        const lines = [mate, rounded([[90, 46], [200, 46]]), rounded([[102, 74.5], [200, 74.5]])];
        const alone = aloneOf('自分', [{ key: '自分', drawn }, ...lines.map((line, index) => ({ key: `${index}`, drawn: line }))]);
        expect(place({ own: drawn, alone, lines }).segment).toBe(2);
    });

    test('ふだんの 3 か所がふさがっていれば、細かく分けた所と、線に寄せた所', () => {
        const drawn = rounded([[0, 0], [200, 0]]);
        const blocks: Rect[] = [66, 100, 134].flatMap((x) => [{ x: x - 9, y: -30, width: 18, height: 28 }, { x: x - 9, y: 2, width: 18, height: 28 }]);
        const spot = place({ own: drawn, alone: [[0, 200]], texts: blocks });
        expect(blocks.some((rect) => meets(rect, boxOf(spot)))).toBe(false);
        // 線の両側 16px だけが空いているときは、線に寄せれば入る
        const low = place({ own: drawn, alone: [[0, 200]], texts: [{ x: -50, y: -40, width: 300, height: 25 }, { x: -50, y: 15, width: 300, height: 25 }] });
        expect(low).toMatchObject({ gap: 1.5 });
        expect(badgeAt([[0, 0], [200, 0]], low, SIZE)).toEqual([low.x, low.y]);
    });

    test('その線だけが通る所がどこもふさがっていれば、ほかの線と一緒に通る所の、始点の側', () => {
        const last: Rect = { x: 90, y: 40, width: 90, height: 60 };
        const spot = place({ alone: [[180, own.length]], texts: [last] });
        expect(spot.segment).toBe(0);
        expect(meets(boxOf(spot), last)).toBe(false);
    });
});

describe('閉じた項目の丸のそば', () => {
    const fold = (more: Partial<FoldSide> = {}): FoldSide => ({ center: [100, 0], reach: 7, bottom: 0, direction: 'LR', isOnLine: true, side: -1, ...more });
    const around = { own: rounded([[100, 0], [300, 0]]), texts: [{ x: 93, y: -7, width: 14, height: 14 }], lines: [], frames: [], taken: [] };

    test('じゃまがなければ、丸のすぐ右の線の上。side が 1 なら下', () => {
        expect(lightestOf(besideFold(fold(), SIZE), around)).toEqual({ box: { x: 107.5, y: -16, ...SIZE }, weight: 0 });
        expect(lightestOf(besideFold(fold({ side: 1 }), SIZE), around)).toMatchObject({ box: { x: 107.5, y: 4 }, weight: 0 });
    });

    test('枠の辺がすぐ右にあれば、線に沿って、辺を越えたすぐ先', () => {
        // 丸の真上も、枠の上の辺に当たる
        const frame: Rect = { x: 0, y: -12, width: 122, height: 24 };
        const found = lightestOf(besideFold(fold(), SIZE), { ...around, frames: [frame] });
        expect(found?.weight).toBe(0);
        expect(found?.box.x).toBeGreaterThan(122);
        expect(found?.box.x).toBeLessThan(126);
        // 線が丸から横へ出ていなければ、離れた所には置かない
        const near = besideFold(fold({ isOnLine: false }), SIZE);
        expect(Math.max(...near.map(({ x }) => x))).toBeLessThan(115);
    });

    test('上から下の項目では、下線の下の、丸の左か右', () => {
        const down = { ...around, own: rounded([[100, 14], [100, 200]]), texts: [{ x: 93, y: 0, width: 14, height: 14 }] };
        const places = (side: -1 | 1) => besideFold(fold({ center: [100, 7], direction: 'TB', side }), SIZE);
        expect(lightestOf(places(-1), down)).toMatchObject({ box: { x: 100 - 7.5 - 16, y: 1 }, weight: 0 });
        expect(lightestOf(places(1), down)).toMatchObject({ box: { x: 107.5, y: 1 }, weight: 0 });
    });

    test('候補がどこもふさがっていれば、重さのいちばん小さい所と、その重さ', () => {
        const found = lightestOf(besideFold(fold(), SIZE), { ...around, texts: [{ x: 0, y: -200, width: 400, height: 400 }] });
        expect(found?.weight).toBe(weightAt(found?.box as Rect, { ...around, texts: [{ x: 0, y: -200, width: 400, height: 400 }] }));
        expect(found?.weight).toBeGreaterThanOrEqual(100);
        expect(lightestOf([], around)).toBeNull();
    });
});

describe('動きの間の置き直し', () => {
    test('止まった線では、探した場所と同じ', () => {
        const spots = [place(), place({ texts: [{ x: 90, y: 50, width: 100, height: 60 }] })];
        for (const spot of spots) {
            const [x, y] = badgeAt(POINTS, spot, SIZE) as Point;
            expect(x).toBeCloseTo(spot.x, 6);
            expect(y).toBeCloseTo(spot.y, 6);
        }
    });

    test('途中の点がある線でも、線分の番号と割合が合う', () => {
        const points: Point[] = [[0, 0], [40, 0], [40, 0], [120, 0]];
        const drawn = rounded(points);
        const spot = place({ own: drawn, alone: [[0, 120]] });
        expect(spot).toMatchObject({ x: 52, segment: 2, ratio: 0.25 });
        expect(badgeAt(points, spot, SIZE)).toEqual([52, -16]);
        // 線分が伸びれば、同じ割合の所へ動く
        expect(badgeAt([[0, 0], [40, 0], [40, 30], [200, 30]], spot, SIZE)).toEqual([80 - 8, 30 - 16]);
    });

    test('線分がなければ null', () => {
        expect(badgeAt([[0, 0], [10, 0]], { segment: 3, ratio: 0.5, side: 1 }, SIZE)).toBeNull();
    });
});
