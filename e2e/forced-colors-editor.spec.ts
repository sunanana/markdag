// 強制カラーモードで、GUI 編集の部品の状態が、影と地の色に頼らずに見分けられること。
// ビルドした配布物の markdag/editor で確かめる。webkit は色の置き換えをしないので、付ける値だけを確かめることになる
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagEditor } from '../src/editor';
import type { EditorHarness } from './editor-harness';

type EditorWindow = Window & { editorHarness: EditorHarness; editor: MarkdagEditor };

const DOC = `---
markdag:
    editor:
        mode: edit
    groups:
        team:
            label: チーム
            color: "#3366cc"
        other:
            label: ほか
            color: "#cc3333"
---

# 計画

- 甲 %team #area:web #owner:alice
- 乙 #area:web
- 丙
`;
const FIRST = 2;
const SECOND = 3;
const node = (id: number): string => `.mdag-node[data-id="${id}"] .mdag-content`;
const OUTLINE = ['outline-style', 'outline-width'];

let errors: string[] = [];

test.beforeAll(() => {
    if (!existsSync(join(resolve('dist'), 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'light' });
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(async (source) => {
        const target = window as unknown as EditorWindow;
        const host = document.createElement('div');
        Object.assign(host.style, { width: '1100px', height: '700px' });
        document.body.replaceChildren(host);
        target.editor = target.editorHarness.editor.mountEditor(host, source, { animate: false });
        await document.fonts.ready;
        target.editor.view.setTransform({ x: 300, y: 350, k: 1 });
    }, DOC);
    await page.locator('.mdag-editor-tool[data-tool="select"]').click();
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

test('今のツールは outline で示し、キーボードのフォーカスもあるときは二重線になる @forced-colors', async ({ page }) => {
    expect(await styleOf(page, '.mdag-editor-tool[aria-pressed="true"]', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-editor-tool[aria-pressed="false"]', OUTLINE))[0]).toBe('none');
    // Tab で移る先のボタンがブラウザの設定で変わるので、キーボードで移ったときの表示を指定してフォーカスを移す
    await page.locator('.mdag-editor-tool[aria-pressed="true"]').evaluate((tool) => (tool as HTMLElement).focus({ focusVisible: true } as FocusOptions));
    await expect(page.locator('.mdag-editor-tool[aria-pressed="true"]:focus-visible')).toHaveCount(1);
    expect(await styleOf(page, '.mdag-editor-tool[aria-pressed="true"]', OUTLINE)).toEqual(['double', '6px']);
});

test('詳細表示の今の選択肢は outline で示す @forced-colors', async ({ page }) => {
    await page.locator('.mdag-editor-tool[data-tool="details"]').hover();
    await expect(page.locator('.mdag-editor-flyout')).toBeVisible();
    expect(await styleOf(page, '.mdag-editor-flyout-item[aria-checked="true"]', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-editor-flyout-item[aria-checked="false"]', OUTLINE))[0]).toBe('none');
});

test('凡例の選んだグループの行は outline で示し、色の四角は文書の色のまま @forced-colors', async ({ page }) => {
    const row = page.locator('.mdag-editor-legend-row[data-group="team"]');
    if (!(await row.isVisible())) await page.locator('.mdag-editor-legend-toggle').click();
    await row.locator('.mdag-editor-legend-name').click();
    expect(await styleOf(page, '.mdag-editor-legend-row[data-group="team"]', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-editor-legend-row[data-group="other"]', OUTLINE))[0]).toBe('none');
    expect(await styleOf(page, '.mdag-editor-legend-row[data-group="team"] .mdag-editor-legend-chip', ['background-color'])).toEqual(['rgb(51, 102, 204)']);
});

test('カラーピッカーの色は文書の色のままで、今の色は outline、読めない値は破線の枠で示す @forced-colors', async ({ page }) => {
    const row = page.locator('.mdag-editor-legend-row[data-group="team"]');
    if (!(await row.isVisible())) await page.locator('.mdag-editor-legend-toggle').click();
    await row.locator('.mdag-editor-legend-chip').click();
    await expect(page.locator('.mdag-editor-color-picker')).toBeVisible();
    const colors = await page.locator('.mdag-editor-swatch').evaluateAll((swatches) => swatches.map((swatch) => getComputedStyle(swatch).backgroundColor));
    expect(new Set(colors).size).toBe(colors.length);
    await page.locator('.mdag-editor-swatch').nth(1).click();
    if (!(await page.locator('.mdag-editor-color-picker').isVisible())) await row.locator('.mdag-editor-legend-chip').click();
    await expect(page.locator('.mdag-editor-swatch[aria-pressed="true"]')).toHaveCount(1);
    expect((await styleOf(page, '.mdag-editor-swatch[aria-pressed="true"]', OUTLINE))[0]).not.toBe('none');
    const hex = page.locator('.mdag-editor-hex');
    const before = await hex.boundingBox();
    expect((await styleOf(page, '.mdag-editor-hex', ['border-top-style']))[0]).toBe('solid');
    await hex.fill('zz');
    await hex.press('Enter');
    expect(await styleOf(page, '.mdag-editor-hex', ['border-top-style', 'border-top-width'])).toEqual(['dashed', '2px']);
    expect(await hex.boundingBox()).toEqual(before);
    // 失敗の通知は、知らせより枠が太い
    await expect(page.locator('.mdag-editor-snackbar[data-kind="error"]')).toBeVisible();
    expect(await styleOf(page, '.mdag-editor-snackbar[data-kind="error"]', ['border-top-width', 'border-top-style'])).toEqual(['3px', 'solid']);
    await page.locator('.mdag-editor-snackbar').evaluate((element) => (element.dataset.kind = 'info'));
    expect(await styleOf(page, '.mdag-editor-snackbar', ['border-top-width', 'border-top-style'])).toEqual(['1px', 'solid']);
});

test('タグ選択の印は、付いている・一部・付いていないを、枠線の太さと種類で示す @forced-colors', async ({ page }) => {
    await page.locator(node(FIRST)).click();
    await page.locator(node(SECOND)).click({ modifiers: ['Shift'] });
    await page.locator('.mdag-editor-bar-button[data-command="tag-select"]').click();
    await expect(page.locator('.mdag-editor-tag-panel')).toBeVisible();
    const names = ['border-top-style', 'border-top-width'];
    const pick = (state: string): string => `.mdag-editor-tag-row[data-state="${state}"] > .mdag-editor-tag-pick[role="menuitemcheckbox"]`;
    expect(await styleOf(page, pick('all'), names, '::before')).toEqual(['solid', '6px']);
    // 四角の全部を枠線が埋める (中に地の色の点が残らない)
    expect(await styleOf(page, pick('all'), ['width', 'height', 'box-sizing'], '::before')).toEqual(['12px', '12px', 'border-box']);
    expect(await styleOf(page, pick('some'), names, '::before')).toEqual(['dashed', '2px']);
    // 選び直して、どちらにも付いていない行を出す
    await page.keyboard.press('Escape');
    await page.locator(node(4)).click();
    await page.locator('.mdag-editor-bar-button[data-command="tag-select"]').click();
    expect(await styleOf(page, pick('none'), names, '::before')).toEqual(['solid', '1px']);
});

test('編集中のタグの行と、入力欄のフォーカスは outline で示す @forced-colors', async ({ page }) => {
    await page.locator(node(FIRST)).click();
    await page.keyboard.press('t');
    await expect(page.locator('.mdag-editor-tag-panel[data-panel="add"]')).toBeVisible();
    expect(await styleOf(page, '.mdag-editor-tag-field:focus', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-editor-tag-field:not(:focus)', OUTLINE))[0]).toBe('none');
    await page.locator('.mdag-editor-tag-row[data-key="owner"] .mdag-editor-tag-pick').click();
    expect(await styleOf(page, '.mdag-editor-tag-row[data-editing]', OUTLINE)).toEqual(['solid', '2px']);
    expect((await styleOf(page, '.mdag-editor-tag-row:not([data-editing])', OUTLINE))[0]).toBe('none');
});

test('区切りの線は枠線で描き、太さは強制カラーモードでないときと同じ @forced-colors', async ({ page }) => {
    await page.locator(node(FIRST)).click();
    await expect(page.locator('.mdag-editor-bar')).toBeVisible();
    expect(await styleOf(page, '.mdag-editor-toolbox-sep', ['border-top-width', 'border-top-style'])).toEqual(['1px', 'solid']);
    expect(await styleOf(page, '.mdag-editor-bar-sep', ['border-left-width', 'border-left-style'])).toEqual(['1px', 'solid']);
    const sizes = (): Promise<string[]> =>
        page.evaluate(() =>
            [...document.querySelectorAll('.mdag-editor-toolbox, .mdag-editor-toolbox-sep, .mdag-editor-bar, .mdag-editor-bar-sep, .mdag-editor-tool, .mdag-editor-segment')].map((element) => {
                const { width, height } = element.getBoundingClientRect();
                return `${element.className} ${width.toFixed(2)} ${height.toFixed(2)}`;
            }),
        );
    const forced = await sizes();
    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    expect(await sizes()).toEqual(forced);
});
