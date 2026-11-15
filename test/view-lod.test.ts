// 引いた倍率のズームの間だけ箱の中身を代わりの絵にする (LoD) かの判定を確かめる。
// 期待は要件から導く: 詳細の文字 13px が画面の上で何画素の高さ (13 x 倍率 x 画面の画素の大きさ) に描かれるかで決め、
// 使っていないときは 8 以下で使い始め、使っている間は 9 を超えるまで使い続ける (寄せと引きのずらし)。
// 画面の画素の大きさが正の有限の数でなければ 1 とみなす。図の操作を通した付け外しと 200ms の待ちは、表示位置の道筋のテストが見る
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOD_ENTER, LOD_LEAVE, LOD_SETTLE, LOD_TEXT_SIZE, usesLod } from '../src/view/view';

const RATIOS = [1, 1.5, 2, 3];
// 画面の画素の大きさ ratio で、詳細の文字が height 画素の高さに描かれる倍率
const scaleFor = (height: number, ratio: number): number => height / (13 * ratio);
// 境界のすぐ外と内 (浮動小数の 1 目盛りよりは十分大きく、見た目には同じ倍率)
const ABOVE = 1 + 1e-12;
const BELOW = 1 - 1e-12;

describe('LoD の目安の値', () => {
    it('目安の文字は詳細の文字 13px で、使い始めは 8 画素以下、使い終わりは 9 画素を超えたとき、止まったと見なす待ちは 200ms', () => {
        expect(LOD_TEXT_SIZE).toBe(13);
        expect(LOD_ENTER).toBe(8);
        expect(LOD_LEAVE).toBe(9);
        expect(LOD_SETTLE).toBe(200);
    });

    it('目安の文字の大きさは、スタイルシートの詳細の文字の大きさと同じ', () => {
        const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
        const rule = /^\.mdag-details\s*\{([^}]*)\}/m.exec(css)?.[1] ?? '';
        expect(/font-size:\s*(\d+(?:\.\d+)?)px/.exec(rule)?.[1]).toBe(String(LOD_TEXT_SIZE));
    });
});

describe('LoD を使うかの判定', () => {
    it.each(RATIOS)('画面の画素の大きさ %s: 使っていないときは、文字の高さが 8 ちょうどで使い始め、8 を少しでも超えると使わない', (ratio) => {
        const k = scaleFor(8, ratio);
        // 境界の倍率で、文字の高さが浮動小数の上でも 8 ちょうどになること (この入力を境界として使ってよいことの確かめ)
        expect(13 * k * ratio).toBe(8);
        expect(usesLod(k, ratio, false)).toBe(true);
        expect(usesLod(k * BELOW, ratio, false)).toBe(true);
        expect(usesLod(k * ABOVE, ratio, false)).toBe(false);
    });

    it.each(RATIOS)('画面の画素の大きさ %s: 使っている間は、文字の高さが 9 ちょうどまで使い続け、9 を少しでも超えると外す', (ratio) => {
        const k = scaleFor(9, ratio);
        expect(13 * k * ratio).toBe(9);
        expect(usesLod(k, ratio, true)).toBe(true);
        expect(usesLod(k * BELOW, ratio, true)).toBe(true);
        expect(usesLod(k * ABOVE, ratio, true)).toBe(false);
    });

    it.each(RATIOS)('画面の画素の大きさ %s: 文字の高さが 8 を超え 9 以下の間は、前の状態のまま (寄せと引きのずらし)', (ratio) => {
        for (const height of [8 * ABOVE, 8.001, 8.5, 8.999, 9]) {
            const k = scaleFor(height, ratio);
            expect(usesLod(k, ratio, false), `高さ ${height} で使っていない`).toBe(false);
            expect(usesLod(k, ratio, true), `高さ ${height} で使っている`).toBe(true);
        }
    });

    it.each(RATIOS)('画面の画素の大きさ %s: 8 以下ではどちらの状態でも使い、9 を超えればどちらの状態でも使わない', (ratio) => {
        for (const height of [0.5, 2, 4, 7.99]) {
            expect(usesLod(scaleFor(height, ratio), ratio, false), `高さ ${height}`).toBe(true);
            expect(usesLod(scaleFor(height, ratio), ratio, true), `高さ ${height}`).toBe(true);
        }
        for (const height of [9.001, 13, 20, 104]) {
            expect(usesLod(scaleFor(height, ratio), ratio, false), `高さ ${height}`).toBe(false);
            expect(usesLod(scaleFor(height, ratio), ratio, true), `高さ ${height}`).toBe(false);
        }
    });

    it('要件の目安の倍率 (画面の画素の大きさ 2): 全体 0.077 と 0.15 と 0.3 では使い、0.5 では使わない', () => {
        // 文字の高さは 0.077 で約 2、0.15 で約 4、0.3 で約 8 (7.8)、0.5 で約 13
        expect(usesLod(0.077, 2, false)).toBe(true);
        expect(usesLod(0.15, 2, false)).toBe(true);
        expect(usesLod(0.3, 2, false)).toBe(true);
        expect(usesLod(0.5, 2, false)).toBe(false);
        expect(usesLod(0.5, 2, true)).toBe(false);
    });

    it('画面の画素の大きさ 2 の切り替えの倍率: 使い始めは 8/26 (0.30769…) 以下、使い終わりは 9/26 (0.34615…) を超えたとき', () => {
        // 場面の表の「0.3077 以下」「0.3462 を超えて」は、この 2 つの倍率を 4 桁に丸めた値
        expect(usesLod(0.3076, 2, false)).toBe(true);
        expect(usesLod(0.3077, 2, false)).toBe(false);
        expect(usesLod(0.3461, 2, true)).toBe(true);
        expect(usesLod(0.3462, 2, true)).toBe(false);
    });

    it('浮動小数の誤差の出る倍率と画面の画素の大きさでも、文字の高さの線で決まる', () => {
        // 0.1 * 3 は 0.30000000000000004。高さは 7.800000000000001 で 8 以下
        expect(usesLod(0.1 * 3, 2, false)).toBe(true);
        // 0.41 * 13 * 1.5 は 7.995 (8 以下)、0.4103 では 8.00085 (8 を超える)
        expect(usesLod(0.41, 1.5, false)).toBe(true);
        expect(usesLod(0.4103, 1.5, false)).toBe(false);
        // 1/3 の倍率と 3 の画面: 高さは 13 (9 を超える)。0.23 では 8.97 (使っている間は続く)
        expect(usesLod(1 / 3, 3, true)).toBe(false);
        expect(usesLod(0.23, 3, true)).toBe(true);
        expect(usesLod(0.23, 3, false)).toBe(false);
        // ズームの 1 段 (1.05 倍) を重ねた倍率: 1 / 1.05^n。画面 2 で使い始めるのは高さが 8 以下になる n (25 段目で 7.68、24 段目は 8.06)
        const steps = Array.from({ length: 40 }, (_, n) => 1 / 1.05 ** n);
        const first = steps.findIndex((k) => usesLod(k, 2, false));
        expect(first).toBe(25);
    });

    it('寄せと引きを切り替えの倍率のあたりで繰り返しても、8 と 9 の間では付け外しが起きない', () => {
        const ratio = 2;
        // 使っていない状態で、高さ 8.2〜8.8 を行き来する
        let shown = false;
        let toggles = 0;
        for (const height of [8.8, 8.2, 8.7, 8.3, 8.6, 8.4, 8.5, 8.2, 8.8]) {
            const next = usesLod(scaleFor(height, ratio), ratio, shown);
            if (next !== shown) toggles += 1;
            shown = next;
        }
        expect({ shown, toggles }).toEqual({ shown: false, toggles: 0 });
        // 7.5 まで引いて使い始めたあと、同じ範囲を行き来しても使い続ける
        shown = usesLod(scaleFor(7.5, ratio), ratio, shown);
        expect(shown).toBe(true);
        for (const height of [8.8, 8.2, 8.7, 8.3, 8.6, 8.4, 8.5, 8.2, 8.8]) {
            const next = usesLod(scaleFor(height, ratio), ratio, shown);
            if (next !== shown) toggles += 1;
            shown = next;
        }
        expect({ shown, toggles }).toEqual({ shown: true, toggles: 0 });
        // 9 を超えるまで寄せると外れる
        expect(usesLod(scaleFor(9.2, ratio), ratio, shown)).toBe(false);
    });

    it('同じ倍率でも、画面の画素の大きさが大きいほど文字が高く描かれ、使わなくなる', () => {
        // 倍率 0.4 の文字の高さ: 1 で 5.2、1.5 で 7.8、2 で 10.4、3 で 15.6
        expect(RATIOS.map((ratio) => usesLod(0.4, ratio, false))).toEqual([true, true, false, false]);
    });

    it.each([0, -0, -1, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
        '画面の画素の大きさが正の有限の数でない (%s) ときは 1 とみなす',
        (ratio) => {
            // 1 とみなせば、倍率 0.5 は高さ 6.5 で使い、倍率 1 は高さ 13 で使わない
            expect(usesLod(0.5, ratio, false)).toBe(true);
            expect(usesLod(1, ratio, false)).toBe(false);
            expect(usesLod(1, ratio, true)).toBe(false);
            expect(usesLod(scaleFor(8, 1), ratio, false)).toBe(true);
            expect(usesLod(scaleFor(8, 1) * ABOVE, ratio, false)).toBe(false);
            expect(usesLod(scaleFor(9, 1), ratio, true)).toBe(true);
            expect(usesLod(scaleFor(9, 1) * ABOVE, ratio, true)).toBe(false);
        },
    );
});
