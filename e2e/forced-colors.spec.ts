// 強制カラーモードで、図と検索の状態が、影と地の色に頼らずに見分けられること。
// 状態のあるなしで、強制カラーモードでも残る値 (outline、疑似要素の枠線、システムの色、画像) が変わるのを見る。
// webkit は色の置き換えをしないので、付ける値だけを確かめることになる
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/index';
import type { Harness } from './harness';

type ColorWindow = Window & { harness: Harness; diagram: MarkdagDiagram };

const DOC = `---
markdag:
    tasks:
        dim:
            states: [x]
    groups:
        team:
            label: チーム
            color: "#3366cc"
            boundary: true
---
# 計画
- 甲 %team
    > 決済の控え
- 決済 乙
    > 決済の覚え
- [ ] 前 [参照](https://example.com/) \`符号\` ==印==
- [x] 後 [参照](https://example.com/) \`符号\` ==印== <button>押す</button>
    > 済みの覚え
- 丙 ~~取り消し~~
`;
const FIRST = 2;
const SECOND = 3;
const OPEN_TASK = 4;
const DONE_TASK = 5;

const node = (id: number): string => `.mdag-node[data-id="${id}"]`;
const box = (id: number): string => `${node(id)} .mdag-box`;
const mark = (id: number): string => `${node(id)} .mdag-note-mark`;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'light' });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    await page.evaluate(async (source) => {
        const target = window as unknown as ColorWindow;
        const host = document.createElement('div');
        Object.assign(host.style, { width: '1000px', height: '600px' });
        document.body.replaceChildren(host);
        target.diagram = target.harness.markdag.render(host, source, { animate: false });
        await document.fonts.ready;
    }, DOC);
    await page.mouse.move(990, 590);
});

test.afterEach(() => expect(errors).toEqual([]));

const styleOf = (page: Page, selector: string, names: string[], pseudo?: string): Promise<string[]> =>
    page.evaluate(
        ({ selector, names, pseudo }) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`${selector} がない`);
            const style = getComputedStyle(element, pseudo);
            return names.map((name) => style.getPropertyValue(name));
        },
        { selector, names, pseudo },
    );

const OUTLINE = ['outline-style', 'outline-width'];
const view = (page: Page, act: 'select' | 'drop', id: number): Promise<void> =>
    page.evaluate(({ act, id }) => {
        const { view } = (window as unknown as ColorWindow).diagram;
        if (act === 'select') view.setSelection([id]);
        else view.setDropTarget(id);
    }, { act, id });

async function search(page: Page, text: string, count: string): Promise<void> {
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type(text);
    await expect(page.locator('.mdag-search-count')).toHaveText(count);
}

test('選んだノードと付け替え先のノードは outline で示す @forced-colors', async ({ page }) => {
    expect((await styleOf(page, box(FIRST), OUTLINE))[0]).toBe('none');
    await view(page, 'select', FIRST);
    await view(page, 'drop', SECOND);
    expect(await styleOf(page, box(FIRST), OUTLINE)).toEqual(['solid', '2px']);
    expect(await styleOf(page, box(SECOND), OUTLINE)).toEqual(['dashed', '2px']);
});

test('今の一致は疑似要素の outline で示し、選択の outline と両方が付く @forced-colors', async ({ page }) => {
    await search(page, '決済 乙', '1 / 1');
    const ring = ['content', 'position', ...OUTLINE];
    expect(await styleOf(page, box(SECOND), ring, '::after')).toEqual(['""', 'absolute', 'solid', '2px']);
    expect((await styleOf(page, box(FIRST), ring, '::after'))[0]).toBe('none');
    await view(page, 'select', SECOND);
    expect(await styleOf(page, box(SECOND), OUTLINE)).toEqual(['solid', '2px']);
    expect(await styleOf(page, box(SECOND), ring, '::after')).toEqual(['""', 'absolute', 'solid', '2px']);
});

test('今の一致の印と、文字の下の地は、ノードの大きさに入らない。検索中に配置し直しても箱は大きくならない @forced-colors', async ({ page }) => {
    const sizes = (): Promise<unknown> =>
        page.evaluate(() => {
            const { view } = (window as unknown as ColorWindow).diagram;
            view.expandAll();
            const placed = [...view.nodeRects()].map(([id, { width, height }]) => [id, width, height]);
            return { placed, inner: [...document.querySelectorAll('.mdag-box')].map((box) => [box.scrollWidth, box.scrollHeight]) };
        });
    const before = await sizes();
    await search(page, '決済 乙', '1 / 1');
    expect(await sizes()).toEqual(before);
    await page.keyboard.press('Escape');
    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    expect(await sizes()).toEqual(before);
});

const grayText = (page: Page): Promise<string> =>
    page.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.color = 'GrayText';
        document.body.append(probe);
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
    });

test('薄く表示するタスクは、文字の色を GrayText にする @forced-colors', async ({ page }) => {
    const gray = await grayText(page);
    for (const part of ['.mdag-box', '.mdag-content a', '.mdag-content code', '.mdag-content mark']) {
        const [dimmed] = await styleOf(page, `${node(DONE_TASK)} ${part}`, ['color']);
        const [plain] = await styleOf(page, `${node(OPEN_TASK)} ${part}`, ['color']);
        expect(dimmed, part).toBe(gray);
        expect(plain, part).not.toBe(gray);
    }
    expect(await styleOf(page, mark(DONE_TASK), ['color', 'border-top-color', 'opacity'])).toEqual([gray, gray, '1']);
});

// 甲から丙への線がある
const FADE_DOC = DOC.replace('    groups:\n', '    relations:\n        depends:\n            - 甲 --> 丙\n    groups:\n').replace('- 丙 ~~取り消し~~', '- 丙');
// 薄くする道筋 3 つ。それぞれ、薄くなるノードとならないノード
const FADES: Array<[string, (page: Page) => Promise<void>]> = [
    ['検索', (page) => search(page, '丙', '1 / 1')],
    ['グループの強調', (page) => page.evaluate(() => (window as unknown as ColorWindow).diagram.view.selectGroup('team'))],
    ['線の強調', (page) => page.locator('.mdag-edge-hit').last().dispatchEvent('click')],
];
for (const [name, fade] of FADES) {
    test(`${name}で薄くなったノードは、文字と印を GrayText にし、下の線を隠す地は透けさせない @forced-colors`, async ({ page }) => {
        const gray = await grayText(page);
        await page.evaluate((source) => (window as unknown as ColorWindow).diagram.update(source), FADE_DOC);
        const canvas = (await styleOf(page, box(FIRST), ['background-color'], '::before'))[0];
        await fade(page);
        const faded = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-node[data-faded]')].map(({ dataset }) => Number(dataset.id)));
        expect(faded).toContain(OPEN_TASK);
        expect(faded).toContain(DONE_TASK);
        for (const id of faded) {
            expect(await styleOf(page, node(id), ['opacity']), `ノード ${id}`).toEqual(['1']);
            expect(await styleOf(page, box(id), ['background-color', 'opacity'], '::before')).toEqual([canvas, '1']);
            expect(await styleOf(page, box(id), ['color'])).toEqual([gray]);
        }
        for (const part of ['.mdag-content a', '.mdag-content code', '.mdag-content mark']) expect(await styleOf(page, `${node(OPEN_TASK)} ${part}`, ['color']), part).toEqual([gray]);
        for (const part of ['.mdag-content code', '.mdag-content mark']) expect((await styleOf(page, `${node(OPEN_TASK)} ${part}`, ['background-color']))[0], part).toMatch(/, 0\)$/);
        for (const id of [SECOND, DONE_TASK]) expect(await styleOf(page, mark(id), ['color', 'border-top-color', 'opacity'])).toEqual([gray, gray, '1']);
        const kept = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-node:not([data-faded])')].map(({ dataset }) => Number(dataset.id)));
        expect(kept.length).toBeGreaterThan(0);
        for (const id of kept) expect(await styleOf(page, box(id), ['color']), `ノード ${id}`).not.toEqual([gray]);
        // 色を替えられない部品は、その部品だけを薄くする
        if (faded.includes(FIRST)) expect(await styleOf(page, `${node(FIRST)} .mdag-bands`, ['opacity'])).toEqual(['0.35']);
    });
}

test('ズームの途中の代わりの絵は、薄くなったノードではノードごと薄くする @forced-colors', async ({ page }) => {
    await search(page, '丙', '1 / 1');
    await page.evaluate(() => document.querySelector('.markdag')?.toggleAttribute('data-lod', true));
    expect(await styleOf(page, node(FIRST), ['opacity'])).toEqual(['0.35']);
    expect(await styleOf(page, `${node(FIRST)} .mdag-bands`, ['opacity'])).toEqual(['1']);
});

test('強制カラーモードでないとき、薄くなったノードはノードごと薄い @forced-colors', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    await search(page, '丙', '1 / 1');
    expect(await styleOf(page, node(FIRST), ['opacity'])).toEqual(['0.35']);
    expect(await styleOf(page, `${node(FIRST)} .mdag-bands`, ['opacity'])).toEqual(['1']);
});

test('「i」の印は、固定を枠線の太さ、詳細の一致を outline で示し、両方が付く @forced-colors', async ({ page }) => {
    const names = ['border-top-width', ...OUTLINE];
    const plain = await styleOf(page, mark(FIRST), names);
    expect(plain.slice(0, 2)).toEqual(['1px', 'none']);
    await page.locator(mark(FIRST)).click();
    await page.mouse.move(990, 590);
    expect((await styleOf(page, mark(FIRST), names))[0]).toBe('3px');
    await page.keyboard.press('Escape');
    expect((await styleOf(page, mark(FIRST), names))[0]).toBe('1px');

    // 検索は、今の一致の吹き出しを固定して開く
    await search(page, '決済の', '1 / 2');
    await expect.poll(() => styleOf(page, mark(FIRST), names)).toEqual(['3px', 'solid', '2px']);
    expect(await styleOf(page, mark(SECOND), names)).toEqual(['1px', 'solid', '2px']);
    // Chromium は字の下に図の背景の色を敷くので、印の地が背景の色でないと「i」が読めない
    const colors = ['background-color', 'color'];
    const root = await styleOf(page, box(FIRST), ['background-color'], '::before');
    for (const dark of [false, true]) {
        await page.locator('.markdag').evaluate((element, on) => element.classList.toggle('markdag-dark', on), dark);
        for (const id of [FIRST, SECOND]) {
            const [ground, text] = await styleOf(page, mark(id), colors);
            expect(ground).toBe(root[0]);
            expect(text).not.toBe(ground);
        }
    }
});

test('検索の一覧の今の行と、入力欄のフォーカスは outline で示す @forced-colors', async ({ page }) => {
    await search(page, '決済', '1 / 2');
    expect(await styleOf(page, '.mdag-search-item[aria-selected="true"]', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-search-item:not([aria-selected="true"])', OUTLINE))[0]).toBe('none');
    expect(await styleOf(page, '.mdag-search-input', OUTLINE)).toEqual(['solid', '2px']);
    await page.locator('.mdag-search-input').evaluate((input) => (input as HTMLElement).blur());
    expect((await styleOf(page, '.mdag-search-input', OUTLINE))[0]).toBe('none');
});

test('ズームの途中の代わりの絵は、利用者の配色の明暗で替わり、図のテーマでは替わらない @forced-colors', async ({ page }) => {
    const root = page.locator('.markdag');
    await root.evaluate((element) => element.setAttribute('data-lod', ''));
    const image = async (): Promise<string | undefined> => (await styleOf(page, box(FIRST), ['background-image'], '::before'))[0];
    const light = await image();
    expect(light).toContain('data:image/png');
    await root.evaluate((element) => element.classList.add('markdag-dark'));
    expect(await image()).toBe(light);
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' });
    const dark = await image();
    expect(dark).toContain('data:image/png');
    expect(dark).not.toBe(light);
    await root.evaluate((element) => element.classList.remove('markdag-dark'));
    expect(await image()).toBe(dark);
});

test('グループの色の帯は、文書の色のまま @forced-colors', async ({ page }) => {
    expect(await styleOf(page, `${node(FIRST)} .mdag-bands i`, ['background-color'])).toEqual(['rgb(51, 102, 204)']);
});

test('文字を縁取らず、箱の地を不透明にして下の線を隠す。ノードの下線は隠さない @forced-colors', async ({ page }) => {
    for (const part of ['.mdag-box', '.mdag-content', '.mdag-content s, .mdag-content del']) {
        expect((await styleOf(page, `${node(6)} ${part}`, ['-webkit-text-stroke-width']))[0], part).toBe('0px');
    }
    const [ground, bottom] = await styleOf(page, box(FIRST), ['background-color', 'bottom'], '::before');
    expect(ground).toMatch(/^rgb\(/);
    // 下線は箱の下の辺を中心に引き、いちばん太いとき (強調) で 3px
    expect(parseFloat(bottom ?? '')).toBeGreaterThanOrEqual(1.5);
    for (const part of [box(FIRST), `${node(OPEN_TASK)} .mdag-content code`]) expect((await styleOf(page, part, ['background-color']))[0], part).toMatch(/, 0\)$/);
});

test('ノードと印の矩形は、強制カラーモードでないときと同じ @forced-colors', async ({ page }) => {
    await search(page, '決済の', '1 / 2');
    await expect(page.locator('.mdag-popover')).toBeVisible();
    const rects = (): Promise<string[]> =>
        page.evaluate(() =>
            [...document.querySelectorAll('.mdag-box, .mdag-note-mark, .mdag-search, .mdag-search-item, .mdag-search-input, .mdag-popover')].map((element) => {
                const { left, top, width, height } = element.getBoundingClientRect();
                return `${element.className} ${[left, top, width, height].map((value) => value.toFixed(2)).join(' ')}`;
            }),
        );
    const forced = await rects();
    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    expect(await rects()).toEqual(forced);
});
