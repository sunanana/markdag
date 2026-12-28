// パンとズームの式の値。計算の順まで決まっているので、丸めずに比べる (順を変えると最後の桁が変わり、図の位置が前のバージョンと合わなくなる)
import { describe, expect, it } from 'vitest';
import { areaPoint, clampScale, CLICK_SLOP, figurePointAt, movedFrom, placeAt, slideTo, wheelFactor } from '../src/view/pan-zoom';

const LIMITS = { min: 0.05, max: 8 };

describe('パンとズームの式', () => {
    it('点の下にある図の点は、位置を引いてから倍率で割る', () => {
        expect(figurePointAt({ x: 10.3, y: -4.7, k: 0.3 }, { x: 100.1, y: 50.2 })).toEqual({ x: (100.1 - 10.3) / 0.3, y: (50.2 - -4.7) / 0.3 });
        expect(figurePointAt({ x: 40, y: 20, k: 2 }, { x: 100, y: 50 })).toEqual({ x: 30, y: 15 });
    });

    it('図の点を点の下に置く。戻した点は元の図の点と同じ', () => {
        expect(placeAt({ x: 40, y: 20, k: 2 }, 4, { x: 100, y: 50 }, { x: 30, y: 15 })).toEqual({ x: -20, y: -10, k: 4 });
        expect(placeAt({ x: 0, y: 0, k: 1 }, 0.3, { x: 100.1, y: 50.2 }, { x: 7.7, y: 3.3 })).toEqual({ x: 100.1 - 7.7 * 0.3, y: 50.2 - 3.3 * 0.3, k: 0.3 });
    });

    it('置いた位置が今と等しければ、今の値を残す (負のゼロを正のゼロに替えない)', () => {
        const kept = placeAt({ x: -0, y: 5, k: 1 }, 1, { x: 3, y: 8 }, { x: 3, y: 3 });
        expect(Object.is(kept.x, -0)).toBe(true);
        expect(Object.is(placeAt({ x: -0, y: 5, k: 1 }, 1, { x: 3, y: 9 }, { x: 3, y: 3 }).x, 0)).toBe(true);
    });

    it('倍率 0 の図からの移動は数にならず、負の無限大も数でない値になる', () => {
        const now = { x: 160, y: 120, k: 0 };
        const point = { x: 200, y: 100 };
        expect(placeAt(now, 0.05, point, figurePointAt(now, point))).toEqual({ x: Number.NaN, y: Infinity, k: 0.05 });
    });

    it('倍率 0 のまま動かすと、領域の右端と下端を越えた値だけが数で残る。ほかの倍率では、どこへ動かしても残る', () => {
        const size = { clientWidth: 600, clientHeight: 300 };
        const held = { x: 30, y: 20 };
        const slid = (k: number, x: number, y: number): number[] => {
            const next = slideTo({ x: 160, y: 120, k }, { x, y }, held, size);
            return [next.x, next.y, next.k];
        };
        expect(slid(0, -700, 300)).toEqual([Number.NaN, Number.NaN, 0]);
        expect(slid(0, 600, 301)).toEqual([Number.NaN, 301, 0]);
        expect(slid(0, 601, 5000)).toEqual([601, 5000, 0]);
        expect(slid(2, -700, 300)).toEqual([-760, 260, 2]);
    });

    it('倍率は上限と下限に丸める。数でない値は数でないまま', () => {
        expect([0.01, 0.05, 1.5, 8, 20].map((k) => clampScale(k, LIMITS))).toEqual([0.05, 0.05, 1.5, 8, 8]);
        expect(clampScale(Number.NaN, LIMITS)).toBeNaN();
    });

    it('入力の点は、領域の左上を引き、親の倍率で割り、領域の枠の幅を引く', () => {
        const area = { left: 10.5, top: 20.25 };
        expect(areaPoint({ clientX: 110.5, clientY: 60.25 }, area, { x: 1, y: 1 }, { left: 2, top: 3 })).toEqual({ x: 98, y: 37 });
        expect(areaPoint({ clientX: 110.5, clientY: 60.25 }, area, { x: 0.5, y: 2 }, { left: 2, top: 3 })).toEqual({ x: 198, y: 17 });
    });

    it.each([
        [{ deltaY: 100, deltaMode: 0, ctrlKey: false }, 2 ** -0.2],
        [{ deltaY: -100, deltaMode: 0, ctrlKey: true }, 2 ** 2],
        [{ deltaY: 3, deltaMode: 1, ctrlKey: false }, 2 ** (-3 * 0.05)],
        [{ deltaY: -1, deltaMode: 2, ctrlKey: false }, 2],
        [{ deltaY: 1, deltaMode: 1, ctrlKey: true }, 2 ** -0.5],
        [{ deltaY: 0, deltaMode: 0, ctrlKey: false }, 1],
    ])('ホイールの量の倍率: %o', (event, factor) => {
        expect(wheelFactor(event)).toBe(factor);
    });

    it('押した所からの距離は直線で数え、4px ちょうどまでは動いたとみなさない', () => {
        const at = (clientX: number, clientY: number): MouseEvent => ({ clientX, clientY }) as MouseEvent;
        expect(CLICK_SLOP).toBe(4);
        expect([at(14, 20), at(14.01, 20), at(13, 23), at(12, 23)].map((event) => movedFrom({ x: 10, y: 20 }, event))).toEqual([false, true, true, false]);
        expect(movedFrom(null, at(100, 100))).toBe(false);
    });
});
