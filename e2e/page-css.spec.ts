// ページの CSS が button と input の大きさと字を決めていても、「i」の印と検索の部品の大きさが変わらないこと。
// 守るのは大きさに効くプロパティだけで、要素名だけのセレクタと、要素名に属性を 1 つ足したセレクタまで。
// 色と影、ノードの中身として書いた button と input には、ページの CSS がそのまま効く
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/index';
import type { Harness } from './harness';

type StyledWindow = Window & { harness: Harness; diagram: MarkdagDiagram };

const SIZES = `box-sizing: content-box; width: 90px; min-width: 120px; max-width: 300px; height: 40px; min-height: 48px; max-height: 90px; margin: 10px; padding: 12px 20px;
    border-width: 4px; flex: 1 0 200px; font: italic 700 20px/2 Georgia, serif; letter-spacing: 2px; word-spacing: 4px; text-transform: uppercase; text-indent: 6px;`;
const PAGE_CSS = {
    '要素名だけ': `button, input { ${SIZES} }`,
    '要素名と属性': `button[type="button"], input[type="text"], input[type="checkbox"] { ${SIZES} }`,
};
const DOC = '---\nmarkdag: {}\n---\n# 計画\n- 甲\n    > 決済の控え\n- 乙 <!-- markdag: fold -->\n    - 決済 B\n    - 決済 C\n';

// 部品ごとのセレクタと、CSS のないときの幅と高さ (文字の大きさで決まる所は null)
const PARTS: Record<string, { selector: string; size: [number | null, number | null] }> = {
    '「i」の印': { selector: '.mdag-node[data-id="2"] .mdag-note-mark', size: [16, 16] },
    検索バー: { selector: '.mdag-search', size: [380, null] },
    入力欄: { selector: '.mdag-search-input', size: [null, null] },
    '前へのボタン': { selector: '.mdag-search-button:nth-of-type(1)', size: [28, 28] },
    '閉じるボタン': { selector: '.mdag-search-button:last-child', size: [28, 28] },
    チェックボックス: { selector: '.mdag-search-options input', size: [13, 13] },
    閉じた枝の件数: { selector: '.mdag-search-inside', size: [null, null] },
};
// 大きさに効く computed style
const PROPERTIES = [
    'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'flex-grow', 'flex-shrink', 'flex-basis',
    'font-family', 'font-weight', 'font-style', 'font-size', 'line-height', 'letter-spacing', 'word-spacing', 'text-transform', 'text-indent',
];

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
});

test.afterEach(() => expect(errors).toEqual([]));

// ページの CSS を図のスタイルシートの前か後に置いて描き、検索を開いて文字を打つ
async function draw(page: Page, css: { text: string; place: 'before' | 'after' } | null, k: number, source = DOC): Promise<void> {
    await page.evaluate(
        async ({ css, source }) => {
            const target = window as unknown as StyledWindow;
            target.diagram?.destroy();
            const host = document.createElement('div');
            Object.assign(host.style, { width: '1000px', height: '600px' });
            document.body.replaceChildren(host);
            for (const old of document.head.querySelectorAll('style[data-page]')) old.remove();
            target.diagram = target.harness.markdag.render(host, source, { animate: false });
            const sheet = document.head.querySelector('style[data-markdag-style]');
            if (!sheet) throw new Error('図のスタイルシートがない');
            if (css) {
                const style = document.createElement('style');
                style.dataset.page = '';
                style.textContent = css.text;
                if (css.place === 'before') sheet.before(style);
                else sheet.after(style);
            }
            await document.fonts.ready;
        },
        { css, source },
    );
    await page.mouse.move(500, 580);
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('決済');
    await expect(page.locator('.mdag-search-count')).toContainText('/ 3');
    await page.evaluate(async (k) => {
        const { view } = (window as unknown as StyledWindow).diagram;
        view.setTransform({ x: 60, y: 300, k });
        // 検索は閉じた枝を開くので、件数の印を出すために、もう一度閉じる
        view.setFolded([3]);
        for (let frame = 0; frame < 4; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    }, k);
}

interface Measured {
    rect: number[];
    style: Record<string, string>;
}

const measure = (page: Page): Promise<Record<string, Measured>> =>
    page.evaluate(
        ({ parts, properties }) =>
            Object.fromEntries(
                parts.map(([name, selector]) => {
                    const element = document.querySelector(selector);
                    if (!element) throw new Error(`${name} がない`);
                    const { left, top, width, height } = element.getBoundingClientRect();
                    const style = getComputedStyle(element);
                    return [name, { rect: [left, top, width, height], style: Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)])) }];
                }),
            ),
        { parts: Object.entries(PARTS).map(([name, { selector }]) => [name, selector] as const), properties: PROPERTIES },
    );

for (const [name, text] of Object.entries(PAGE_CSS)) {
    for (const place of ['before', 'after'] as const) {
        // 倍率 0.4 では、閉じた枝の件数が数字だけの丸になる
        for (const k of [1, 0.4]) {
            test(`ページの CSS (${name}) を図のスタイルシートの${place === 'before' ? '前' : '後'}に置いても、部品の矩形と大きさが変わらない (倍率 ${k}) @page-css`, async ({ page }) => {
                await draw(page, null, k);
                const plain = await measure(page);
                await draw(page, { text, place }, k);
                expect(await measure(page)).toEqual(plain);
            });
        }
    }
}

test('CSS のないときの部品の大きさ @page-css', async ({ page }) => {
    await draw(page, null, 1);
    const plain = await measure(page);
    for (const [name, { size }] of Object.entries(PARTS)) {
        for (const [at, expected] of size.entries()) if (expected !== null) expect(plain[name]?.rect[2 + at], `${name} の${at === 0 ? '幅' : '高さ'}`).toBeCloseTo(expected, 1);
    }
});

test('ノードの中身として書いた button と input には、ページの CSS がそのまま効く @page-css', async ({ page }) => {
    const source = DOC.replace('    > 決済の控え\n', '    > 決済の控え\n\n    <button type="button" class="own">押す</button> <input type="text" class="own">\n');
    const read = (): Promise<string[][]> =>
        page.evaluate((properties) => [...document.querySelectorAll('.mdag-nodes .own')].map((element) => properties.map((property) => getComputedStyle(element).getPropertyValue(property))), PROPERTIES);
    await draw(page, { text: PAGE_CSS['要素名だけ'], place: 'after' }, 1, source);
    const styled = await read();
    expect(styled).toHaveLength(2);
    for (const values of styled) {
        const of = (property: string): string | undefined => values[PROPERTIES.indexOf(property)];
        expect([of('min-width'), of('padding-left'), of('font-size'), of('letter-spacing'), of('text-transform')]).toEqual(['120px', '20px', '20px', '2px', 'uppercase']);
    }
});

test('大きさを変えたいときは、部品の class に図の要素とその外の class を足したセレクタで変えられる。部品の class だけでは変わらない @page-css', async ({ page }) => {
    const parts = ['.mdag-note-mark', '.mdag-search-input', '.mdag-search-button', '.mdag-search-inside', '.mdag-search-options input'];
    const rule = (prefix: string): string => `${parts.map((part) => `${prefix}${part}`).join(', ')} { flex: none; width: 47px; height: 31px; }`;
    const sizes = (): Promise<string[]> =>
        page.evaluate(
            (parts) =>
                parts.map((part) => {
                    const { width, height } = getComputedStyle(document.querySelector(part) as Element);
                    return `${width} ${height}`;
                }),
            parts,
        );
    await page.evaluate(() => document.body.classList.add('app'));
    await draw(page, null, 1);
    const plain = await sizes();
    await draw(page, { text: rule(''), place: 'before' }, 1);
    expect(await sizes()).toEqual(plain);
    await draw(page, { text: rule('.app .markdag '), place: 'before' }, 1);
    expect(await sizes()).toEqual(parts.map(() => '47px 31px'));
});
