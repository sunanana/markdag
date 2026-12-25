// 押されたキーが検索のどの操作になるか (画面に触れない部分) を確かめる: 入力欄、検索バーのほかの部品、図のそれぞれで。
// 期待は要件から導く: macOS は ⌘、ほかは Ctrl だけで受け、変換中のキーはどれも操作にならない
import { describe, expect, it } from 'vitest';
import { barKey, inputKey, isApplePlatform, pageKey, type KeyPress } from '../src/search/keys';

const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...more });
const PLACES = [
    ['入力欄', inputKey],
    ['検索バーのほかの部品', barKey],
    ['図', pageKey],
] as const;
const META = { metaKey: true };
const CTRL = { ctrlKey: true };
const SHIFT = { shiftKey: true };

describe('OS の区分', () => {
    it.each(['MacIntel', 'iPhone', 'iPad', 'iPod'])('%s は ⌘ で受ける', (platform) => expect(isApplePlatform(platform)).toBe(true));
    it.each(['Win32', 'Linux x86_64', '', undefined])('%s は Ctrl で受ける', (platform) => expect(isApplePlatform(platform)).toBe(false));
});

describe.each(PLACES)('%s のキー', (_, keyOf) => {
    it('検索を開くのは、macOS では ⌘F だけ、ほかでは Ctrl+F だけ', () => {
        expect(keyOf(press('f', META), true)).toBe('open');
        expect(keyOf(press('f', CTRL), true)).toBeNull();
        expect(keyOf(press('f', CTRL), false)).toBe('open');
        expect(keyOf(press('f', META), false)).toBeNull();
    });

    it('Caps Lock の大文字でも受ける', () => {
        expect(keyOf(press('F', META), true)).toBe('open');
        expect(keyOf(press('G', META), true)).toBe('next');
    });

    it('修飾キーのない文字、⇧ や ⌥ を足した F、⌘ と Ctrl の両方は受けない', () => {
        expect(keyOf(press('f'), true)).toBeNull();
        expect(keyOf(press('g'), false)).toBeNull();
        expect(keyOf(press('F', { ...META, ...SHIFT }), true)).toBeNull();
        expect(keyOf(press('f', { ...META, altKey: true }), true)).toBeNull();
        for (const apple of [true, false]) expect(keyOf(press('f', { ...META, ...CTRL }), apple)).toBeNull();
    });

    it('⌘G は次、⇧⌘G は前 (macOS のほかは Ctrl)', () => {
        expect(keyOf(press('g', META), true)).toBe('next');
        expect(keyOf(press('G', { ...META, ...SHIFT }), true)).toBe('previous');
        expect(keyOf(press('g', CTRL), false)).toBe('next');
        expect(keyOf(press('G', { ...CTRL, ...SHIFT }), false)).toBe('previous');
        expect(keyOf(press('g', CTRL), true)).toBeNull();
        expect(keyOf(press('g', { ...META, altKey: true }), true)).toBeNull();
    });

    it('Esc は閉じる', () => {
        expect(keyOf(press('Escape'), true)).toBe('close');
        expect(keyOf(press('Escape'), false)).toBe('close');
    });

    it('変換中のキーは受けない (確定のあとに keyCode 229 で届くものも)', () => {
        for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
            for (const key of ['Enter', 'Escape', 'ArrowDown', 'ArrowUp']) expect(keyOf(press(key, composing), true)).toBeNull();
            expect(keyOf(press('f', { ...META, ...composing }), true)).toBeNull();
            expect(keyOf(press('g', { ...META, ...composing }), true)).toBeNull();
        }
    });

    it('検索に関係のないキーは受けない', () => {
        for (const key of ['a', 'Tab', ' ', 'ArrowLeft', 'Home', 'Backspace']) expect(keyOf(press(key), true)).toBeNull();
        expect(keyOf(press('a', META), true)).toBeNull();
        expect(keyOf(press('z', META), true)).toBeNull();
    });
});

describe('Enter と矢印', () => {
    it('入力欄では、Enter と ↓ は次、Shift+Enter と ↑ は前', () => {
        expect(inputKey(press('Enter'), true)).toBe('next');
        expect(inputKey(press('ArrowDown'), true)).toBe('next');
        expect(inputKey(press('Enter', SHIFT), true)).toBe('previous');
        expect(inputKey(press('ArrowUp'), true)).toBe('previous');
    });

    it('入力欄でも、修飾キーを足した Enter と矢印は受けない (文字の選択などはブラウザに任せる)', () => {
        for (const modifier of [META, CTRL, { altKey: true }]) {
            for (const key of ['Enter', 'ArrowDown', 'ArrowUp']) expect(inputKey(press(key, modifier), true)).toBeNull();
        }
        for (const key of ['ArrowDown', 'ArrowUp']) expect(inputKey(press(key, SHIFT), true)).toBeNull();
    });

    it('検索バーのほかの部品と図の上では受けない (ボタンはその部品が押される)', () => {
        for (const key of ['Enter', 'ArrowDown', 'ArrowUp', ' ']) {
            expect(barKey(press(key), true)).toBeNull();
            expect(pageKey(press(key), true)).toBeNull();
        }
    });
});
