// 画面の px から、図の要素の中の px への直し方。親が縮んでいない図では、引き算だけの計算と 1 ビットも違わない
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientSpaceOf } from '../src/view/client-space';

interface Shape {
    left: number;
    top: number;
    width: number;
    height: number;
}

// screen は画面の矩形、style は getComputedStyle の幅と高さ
function elementOf(screen: Shape, style: { width: string; height: string } | null): HTMLElement {
    const element = { getBoundingClientRect: () => screen };
    if (style === null) vi.stubGlobal('getComputedStyle', undefined);
    else vi.stubGlobal('getComputedStyle', (asked: unknown) => (asked === element ? style : { width: '', height: '' }));
    return element as unknown as HTMLElement;
}

afterEach(() => vi.unstubAllGlobals());

describe('clientSpaceOf', () => {
    const inner = { left: 130.7, top: 41.3, width: 33.1, height: 20.9 };

    it('縮んでいなければ、左上を引くだけの値と 1 ビットも違わない', () => {
        const screen = { left: 10.1, top: 20.2, width: 1000, height: 600.375 };
        const space = clientSpaceOf(elementOf(screen, { width: '1000px', height: '600.375px' }));
        expect(space.width).toBe(1000);
        expect(space.height).toBe(600.375);
        expect(space.rect(inner)).toEqual({ x: inner.left - screen.left, y: inner.top - screen.top, width: inner.width, height: inner.height });
        expect(space.point(130.7, 41.3)).toEqual({ x: 130.7 - 10.1, y: 41.3 - 20.2 });
        expect(space.lengthY(12.3)).toBe(12.3);
    });

    it('倍率と 1 の差が 0.0001 未満なら、測り方の誤差とみなして 1 にする', () => {
        const screen = { left: 0, top: 0, width: 1000.05, height: 600.03 };
        const space = clientSpaceOf(elementOf(screen, { width: '1000px', height: '600px' }));
        expect(space.rect(inner)).toEqual({ x: inner.left, y: inner.top, width: inner.width, height: inner.height });
        expect(space.width).toBe(1000.05);
    });

    it('縮んでいれば、横と縦をそれぞれの倍率で割る', () => {
        const space = clientSpaceOf(elementOf({ left: 100, top: 50, width: 500, height: 150 }, { width: '1000px', height: '600px' }));
        expect(space.width).toBe(1000);
        expect(space.height).toBe(600);
        expect(space.rect({ left: 110, top: 60, width: 20, height: 10 })).toEqual({ x: 20, y: 40, width: 40, height: 40 });
        expect(space.point(105, 55)).toEqual({ x: 10, y: 20 });
        expect(space.lengthY(5)).toBe(20);
    });

    it('高さに端数があっても、整数に丸めた大きさでは割らない', () => {
        const space = clientSpaceOf(elementOf({ left: 0, top: 0, width: 500, height: 150.1875 }, { width: '1000px', height: '300.375px' }));
        expect(space.rect({ left: 0, top: 12000, width: 0, height: 0 }).y).toBe(24000);
    });

    const unknown: Array<[string, Shape, { width: string; height: string } | null]> = [
        ['大きさが 0', { left: 5, top: 6, width: 0, height: 0 }, { width: '1000px', height: '600px' }],
        ['大きさが数にならない', { left: 5, top: 6, width: 500, height: 300 }, { width: 'auto', height: 'auto' }],
        ['getComputedStyle の大きさが 0', { left: 5, top: 6, width: 500, height: 300 }, { width: '0px', height: '0px' }],
        ['getComputedStyle がない', { left: 5, top: 6, width: 500, height: 300 }, null],
    ];
    for (const [name, screen, style] of unknown) {
        it(`${name}ときの倍率は 1`, () => {
            const space = clientSpaceOf(elementOf(screen, style));
            expect(space.rect(inner)).toEqual({ x: inner.left - 5, y: inner.top - 6, width: inner.width, height: inner.height });
            expect([space.width, space.height]).toEqual([screen.width, screen.height]);
        });
    }
});
