// 今の一致を見える所に入れる計算 (画面に触れない部分) を確かめる: 見えているか、最短の移動、読める倍率、吹き出しの高さの上限。
// 期待は要件から導く: 動かすのは一致が画面の外か検索バーの下にあるときだけで、動かしたあとは検索バーと重ならず、辺から 24 px 空く
import { describe, expect, it } from 'vitest';
import type { Rect } from '../src/layout/layout';
import { isClear, moveInto, popoverRoom, readableScale, type Area } from '../src/search/place';

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const AREA: Area = { width: 1000, height: 600, left: 0, bar: rect(610, 10, 380, 200) };
const STAY = { x: 0, y: 0 };

const movedBy = (box: Rect, { x, y }: { x: number; y: number }): Rect => rect(box.x + x, box.y + y, box.width, box.height);

describe('全体が見えているか', () => {
    it('図の中にあり、検索バーに重ならなければ見えている', () => {
        expect(isClear([rect(100, 100, 200, 40)], AREA)).toBe(true);
        expect(isClear([], AREA)).toBe(true);
    });

    it('余白がなくても、辺に接していれば見えている', () => {
        expect(isClear([rect(0, 0, 610, 600)], AREA)).toBe(true);
        expect(isClear([rect(610, 210, 390, 390)], AREA)).toBe(true);
    });

    it('検索バーに少しでも重なれば見えていない', () => {
        expect(isClear([rect(700, 50, 100, 40)], AREA)).toBe(false);
        expect(isClear([rect(600, 100, 11, 40)], AREA)).toBe(false);
        expect(isClear([rect(610, 209, 100, 40)], AREA)).toBe(false);
    });

    it.each([
        ['左', rect(-1, 300, 50, 20)],
        ['上', rect(100, -1, 50, 20)],
        ['右', rect(951, 300, 50, 20)],
        ['下', rect(100, 581, 50, 20)],
    ])('図の%sの辺からはみ出せば見えていない', (_, box) => {
        expect(isClear([box], AREA)).toBe(false);
    });

    it('1 つでも見えていない矩形があれば、全体は見えていない', () => {
        expect(isClear([rect(100, 100, 200, 40), rect(100, 580, 200, 40)], AREA)).toBe(false);
    });

    it('左の辺に部品がある図では、その下に入った矩形は見えていない', () => {
        expect(isClear([rect(59, 300, 100, 40)], { ...AREA, left: 60 })).toBe(false);
        expect(isClear([rect(60, 300, 100, 40)], { ...AREA, left: 60 })).toBe(true);
    });
});

describe('見える所に入れる移動', () => {
    it('余白まで空いていれば動かない', () => {
        expect(moveInto([rect(100, 100, 200, 40)], AREA)).toEqual(STAY);
    });

    it('検索バーの下に隠れた箱は、左へ 214 ではなく、短いほうの下へ 184 動く', () => {
        expect(moveInto([rect(700, 50, 100, 40)], AREA)).toEqual({ x: 0, y: 184 });
    });

    it('検索バーの左の端に近い箱は、左へ動く', () => {
        expect(moveInto([rect(600, 50, 100, 40)], AREA)).toEqual({ x: -114, y: 0 });
    });

    it('右下の外の箱は、右と下の辺から 24 px 空く所まで戻る', () => {
        expect(moveInto([rect(900, 580, 200, 40)], AREA)).toEqual({ x: -124, y: -44 });
    });

    it('左上の外の箱は、左と上の辺から 24 px 空く所まで戻る', () => {
        expect(moveInto([rect(-300, -80, 200, 40)], AREA)).toEqual({ x: 324, y: 104 });
    });

    it('左の辺に部品がある図では、その右の 24 px から始める', () => {
        expect(moveInto([rect(20, 300, 100, 40)], { ...AREA, left: 60 })).toEqual({ x: 64, y: 0 });
    });

    it('大きい候補が入らなければ、次の候補だけを入れる', () => {
        const text = rect(300, 700, 40, 20);
        expect(moveInto([rect(280, 0, 300, 900), text], AREA)).toEqual({ x: 0, y: -144 });
        // 大きいほうが入れば、大きいほうに合わせる
        expect(moveInto([rect(280, 180, 300, 500), text], AREA)).toEqual({ x: 0, y: -104 });
    });

    it('検索バーがなければ、図の全体が空いている', () => {
        expect(moveInto([rect(700, 50, 100, 40)], { ...AREA, bar: null })).toEqual(STAY);
        expect(moveInto([rect(950, 50, 100, 40)], { ...AREA, bar: null })).toEqual({ x: -74, y: 0 });
    });

    it('どの候補も入らなければ、最後の候補を広いほうの空きの左上にそろえる', () => {
        // 左の空き 610 × 600 と、下の空き 1000 × 390 では、下のほうが広い
        const wide = rect(-50, 300, 970, 40);
        expect(movedBy(wide, moveInto([wide], AREA))).toEqual(rect(24, 234, 970, 40));
    });

    it('検索バーで図がほとんど埋まるときは、バーと重なっても図の中に収める', () => {
        const small: Area = { width: 300, height: 200, left: 0, bar: rect(10, 10, 280, 180) };
        const box = rect(50, 50, 60, 20);
        const moved = movedBy(box, moveInto([box], small));
        expect(moved).toEqual(rect(24, 180, 60, 20));
        expect(isClear([moved], { ...small, bar: null })).toBe(true);
    });

    it('候補がなければ動かない', () => {
        expect(moveInto([], AREA)).toEqual(STAY);
    });
});

describe('文字が読める倍率', () => {
    it.each([
        [0.3, 16, 1],
        [0.1, 16, 1],
        [0.687, 16, 1],
        [0.5, 20, 0.8],
        [0.3, 32, 0.5],
    ])('倍率 %d で文字が %d px なら、画面で 11 px より小さいので、16 px になる %d まで拡大する', (k, size, expected) => {
        expect(readableScale(k, size)).toBeCloseTo(expected, 10);
    });

    it.each([
        [0.6875, 16],
        [0.7, 16],
        [1, 16],
        [2, 16],
        [0.55, 20],
        [1, 11],
    ])('倍率 %d で文字が %d px なら、画面で 11 px 以上なので、倍率を変えない', (k, size) => {
        expect(readableScale(k, size)).toBe(k);
    });

    it.each([
        [0.9, 11],
        [0.5, 6],
        [0.7, 14],
    ])('倍率 %d で文字が %d px なら、等倍でも 16 px に届かないが、等倍より上げない', (k, size) => {
        expect(readableScale(k, size)).toBe(1);
    });

    it.each([
        [1.05, 10],
        [1.5, 6],
    ])('倍率 %d で文字が %d px なら、11 px より小さくても今の倍率より下げない', (k, size) => {
        expect(readableScale(k, size)).toBe(k);
    });
});

describe('吹き出しの高さの上限', () => {
    const box = rect(100, 100, 200, 40);
    const name = rect(110, 105, 180, 30);

    it('検索バーの左に入る幅なら、図の高さから箱と余白を引いた高さ', () => {
        expect(popoverRoom(AREA, box, name, 340, 1)).toBe(512);
    });

    it('左に入らない幅なら、検索バーの下の高さから引く', () => {
        expect(popoverRoom(AREA, box, name, 600, 1)).toBe(302);
    });

    it('箱が高くて余りがなくても 80 は残す', () => {
        expect(popoverRoom(AREA, rect(100, 100, 200, 580), rect(110, 105, 180, 30), 340, 1)).toBe(80);
    });

    it('名前が箱の下の辺まで来ていれば、名前の下のすき間の分も引く', () => {
        expect(popoverRoom(AREA, box, rect(110, 105, 180, 35), 340, 2)).toBe(508);
    });
});
