// GUI 編集で選んだノードの原文の事実 (inspectNode) を、同じ原文の間は 1 度だけ引くことを、ビルドした配布物で確かめる。
// 引いた回数は wasm の関数 (mdag_inspect_node) の呼び出しで数え、投げたとき (異常終了) も同じ所で起こす。
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

interface Inspections {
    count: number;
    // これから投げる回数
    failures: number;
}
type EditorWindow = Window & { editorHarness: EditorHarness; editor: MarkdagEditor; inspections: Inspections };

// ノードは R 1、見出し 2、一 3、二 4、三 5
const DOC = ['---', 'markdag:', '    editor:', '        mode: edit', '---', '', '# R', '', '## 見出し', '', '- 一', '', '  > 詳しく', '- [ ] 二', '- 三', ''].join('\n');

test.beforeAll(() => {
    if (!existsSync(join(resolve('dist'), 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

async function open(page: Page): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
        const inspections: Inspections = { count: 0, failures: 0 };
        (window as unknown as EditorWindow).inspections = inspections;
        const Original = WebAssembly.Instance;
        WebAssembly.Instance = new Proxy(Original, {
            construct(target, args: [WebAssembly.Module, WebAssembly.Imports]) {
                const exports = { ...new target(...args).exports } as Record<string, unknown>;
                const inspect = exports.mdag_inspect_node as (...given: unknown[]) => unknown;
                exports.mdag_inspect_node = (...given: unknown[]) => {
                    inspections.count += 1;
                    if (inspections.failures > 0) {
                        inspections.failures -= 1;
                        throw new WebAssembly.RuntimeError('unreachable');
                    }
                    return inspect(...given);
                };
                return { exports };
            },
        });
    });
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate((markdown) => {
        const target = window as unknown as EditorWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        target.editor = target.editorHarness.editor.mountEditor(container, markdown, { animate: false });
    }, DOC);
    await expect(page.locator('#a .mdag-node')).toHaveCount(5);
    return errors;
}

// ノードの名前の文字の上の点
async function labelPoint(page: Page, id: number): Promise<[number, number]> {
    const box = await page.locator(`#a .mdag-node[data-id="${id}"] .mdag-content`).boundingBox();
    if (box === null) throw new Error(`ノード ${id} が見えない`);
    return [box.x + box.width / 2, box.y + Math.min(box.height / 2, 10)];
}
const pressNode = async (page: Page, id: number): Promise<void> => page.mouse.click(...(await labelPoint(page, id)));

// 前に数えてから引いた回数
const taken = (page: Page): Promise<number> =>
    page.evaluate(() => {
        const { inspections } = window as unknown as EditorWindow;
        const { count } = inspections;
        inspections.count = 0;
        return count;
    });
const failNext = (page: Page, times: number): Promise<void> => page.evaluate((times) => void ((window as unknown as EditorWindow).inspections.failures = times), times);
const shown = (page: Page, selector: string) => page.locator(`#a ${selector}`).filter({ visible: true });
const enabledButtons = (page: Page): Promise<number> => shown(page, '.mdag-editor-bar-button:enabled:not([aria-disabled="true"])').count();

test.describe('選んだノードの原文の事実', () => {
    test('選ぶ、帯、+、名前、詳細、タグを通して 1 度だけ引き、原文が変われば引き直す', async ({ page }) => {
        const errors = await open(page);
        await taken(page);
        await pressNode(page, 3);
        await expect(shown(page, '.mdag-editor-bar')).toHaveCount(1);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        await page.keyboard.press('Enter');
        await expect(shown(page, '.mdag-editor-name-input')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await page.keyboard.press('d');
        await expect(shown(page, '.mdag-editor-details-editor')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await page.keyboard.press('t');
        await page.keyboard.press('Escape');
        expect(await taken(page)).toBe(1);
        // 別のノードは別に引き、戻っても引き直さない
        await pressNode(page, 5);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        await pressNode(page, 3);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        expect(await taken(page)).toBe(1);
        await page.evaluate((markdown) => void (window as unknown as EditorWindow).editor.setSource(markdown), DOC.replace('詳しく', 'もっと'));
        await pressNode(page, 3);
        await page.keyboard.press('d');
        await expect(shown(page, '.mdag-editor-details-editor textarea')).toHaveValue('もっと');
        expect(await taken(page)).toBe(1);
        expect(errors).toEqual([]);
    });

    test('+ を出すときに投げたら外へ伝わり、次に選んだときは引き直して出る', async ({ page }) => {
        const errors = await open(page);
        await failNext(page, 1);
        await pressNode(page, 3);
        await expect.poll(() => errors.length).toBe(1);
        expect(errors[0]).toContain('異常終了');
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(0);
        await pressNode(page, 5);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        await pressNode(page, 3);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        expect(await enabledButtons(page)).toBeGreaterThan(0);
        expect(errors).toHaveLength(1);
    });

    test('帯は投げたことも同じ原文の間は覚え、+ と名前と詳細は引き直す', async ({ page }) => {
        const errors = await open(page);
        // 2 つ以上を選んだときは + を出さないので、帯が先に引く。足したノード 3 で投げる
        await pressNode(page, 5);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        await taken(page);
        await failNext(page, 1);
        await page.keyboard.down('Shift');
        await pressNode(page, 3);
        await page.keyboard.up('Shift');
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(0);
        await expect(shown(page, '.mdag-editor-bar')).toHaveCount(1);
        expect(await taken(page)).toBe(1);
        await pressNode(page, 3);
        await expect(shown(page, '.mdag-editor-plus')).toHaveCount(2);
        await expect(shown(page, '.mdag-editor-bar')).toHaveCount(1);
        expect(await enabledButtons(page)).toBe(0);
        await page.keyboard.press('Enter');
        await expect(shown(page, '.mdag-editor-name-input')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await page.keyboard.press('d');
        await expect(shown(page, '.mdag-editor-details-editor')).toHaveCount(1);
        await page.keyboard.press('Escape');
        // 原文が変われば帯も引き直す
        await page.evaluate((markdown) => void (window as unknown as EditorWindow).editor.setSource(markdown), DOC.replace('詳しく', 'もっと'));
        await pressNode(page, 3);
        await expect.poll(() => enabledButtons(page)).toBeGreaterThan(0);
        expect(errors).toEqual([]);
    });
});
