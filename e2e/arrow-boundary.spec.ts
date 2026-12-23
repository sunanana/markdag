// 向きの違う範囲の境目にいるノードの矢印キー (縦積みと枠ごとの向きの計画、関門の答え 2/13 = b「見えるとおりに従う」、2026-12-22)。
// 親へ戻るキーと兄弟へ進むキーは外側の向き (親が並べる範囲の向き)、子へ進むキーは内側の向き (そのノードの子が並ぶ向き)。
// 子へ進むキーが兄弟のキーとぶつかるときは子が勝ち、押し出された兄弟は空いたキー (外側の向きなら子へ進んでいたキー) へ移る。
// 境目にいないノードと direction を書かない図は段 7 のまま。閉じた枝は子へ進むキー (内側の向き) で開き、兄弟へ移るキーでは開かない。
// 押す前に、境目のノードとその親の nodeDirection が見本の形 (外側と内側の向きが違う) になっていることを確かめる。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build。
// 入力の Markdown は計画の確認用の見本 (tools/samples/gui の tb-with-lr-frame、lr-with-tb-frame、plain) の写しと、その変種
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type ArrowWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const VIEWPORT = { width: 1400, height: 1000 };

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const TB_FRONTMATTER = ['---', 'title: 上から下の図の中に左から右の枠', 'markdag:', '    direction: TB', '    groups:', '        build:', '            label: 開発チーム', '            boundary: true', '            direction: LR', '---', ''];
const LR_FRONTMATTER = ['---', 'title: 左から右の図の中に上から下の枠', 'markdag:', '    groups:', '        design:', '            label: 設計チーム', '            boundary: true', '            direction: TB', '---', ''];

const TB_WITH_LR_FRAME = md([...TB_FRONTMATTER, '# 新機能', '', '## 設計', '### 画面', '### API', '### DB', '', '## 実装 %build', '### フロント', '### バック', '', '## 検証', '### E2E']);

const LR_WITH_TB_FRAME = md([...LR_FRONTMATTER, '# 新機能', '', '## 設計 %design', '### 画面', '### API', '', '## 実装', '### フロント', '### バック']);

// 変種: 左から右の枠を最後の兄弟 (検証) に付けた形
const TB_WITH_LR_LAST = md([...TB_FRONTMATTER, '# 新機能', '', '## 設計', '### 画面', '', '## 実装', '### フロント', '', '## 検証 %build', '### E2E', '### 手動']);

// 変種: 兄弟を 3 つにし、上から下の枠を最初 (設計) と最後 (検証) の兄弟に付けた形
const LR_WITH_TB_THREE = md([...LR_FRONTMATTER, '# 新機能', '', '## 設計 %design', '### 画面', '### API', '', '## 実装', '### フロント', '', '## 検証 %design', '### E2E', '### 手動']);

// 変種: 左から右の枠のノード (実装) に子がない形
const TB_WITH_LR_LEAF = md([...TB_FRONTMATTER, '# 新機能', '', '## 設計', '### 画面', '', '## 実装 %build', '', '## 検証', '### E2E']);

// 変種: 上から下の枠のノード (設計) に子がない形
const LR_WITH_TB_LEAF = md([...LR_FRONTMATTER, '# 新機能', '', '## 設計 %design', '', '## 実装', '### フロント']);

const PLAIN = md(['# 新機能', '', '## 設計', '### 画面', '### API', '', '## 実装']);

function collectErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    return errors;
}

async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))));
}

async function mount(page: Page, source: string): Promise<void> {
    await page.setViewportSize(VIEWPORT);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as ArrowWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            container.style.width = `${viewport.width}px`;
            container.style.height = `${viewport.height}px`;
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
        },
        { source, viewport: VIEWPORT },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await settle(page);
}

async function nodeId(page: Page, label: string): Promise<number> {
    const id = await page.evaluate((label) => {
        const editor = (window as unknown as ArrowWindow).editor!;
        return editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? null;
    }, label);
    if (id === null) throw new Error(`「${label}」のノードがない`);
    return id;
}

async function directionOf(page: Page, label: string): Promise<string> {
    const id = await nodeId(page, label);
    return page.evaluate((id) => (window as unknown as ArrowWindow).editor!.view.nodeDirection(id), id);
}

// 選んでいるノードのラベル (1 つも選んでいなければ空の配列)
async function selectedLabels(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const editor = (window as unknown as ArrowWindow).editor!;
        const selection = editor.getSelection();
        const nodes = editor.view.getDocument()?.parsed.nodes ?? [];
        return selection.kind === 'nodes' ? selection.nodes.map((node) => nodes.find((item) => item.id === node.id)?.refText ?? `?${node.id}`) : [];
    });
}

// 矢印キーのあとの見える所まで動かす動きが終わるまで待つ (ノードの画面の位置が 2 回続けて同じになるまで)
async function waitStill(page: Page, id: number): Promise<void> {
    let last = '';
    for (let i = 0; i < 40; i++) {
        const now = await page.evaluate((id) => JSON.stringify((window as unknown as ArrowWindow).editor!.view.nodeRects([id]).get(id) ?? null), id);
        if (now === last) return;
        last = now;
        await page.waitForTimeout(100);
    }
}

// ノードの箱の真ん中を押して選ぶ。すでにそのノードだけを選んでいるときは押さない (選んでいるノードを押し直さない)
async function selectNode(page: Page, label: string): Promise<void> {
    if ((await selectedLabels(page)).join() === label) return;
    const id = await nodeId(page, label);
    // 選んでいるノードのコンテキストメニューが押したいノードに重なることがあるので、先に Esc で選択を外す
    if ((await selectedLabels(page)).length > 0) {
        await page.keyboard.press('Escape');
        await settle(page);
        expect(await selectedLabels(page), 'Esc で選択を外した').toEqual([]);
    }
    await waitStill(page, id);
    const box = await page.evaluate((id) => {
        const rect = (window as unknown as ArrowWindow).editor!.view.nodeRects([id]).get(id);
        const layer = document.querySelector('#a .mdag-editor');
        if (!rect || !layer) return null;
        const origin = layer.getBoundingClientRect();
        return { x: origin.x + rect.x, y: origin.y + rect.y, width: rect.width, height: rect.height };
    }, id);
    if (!box) throw new Error(`「${label}」の箱がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    expect(await selectedLabels(page), `「${label}」を選んでいる`).toEqual([label]);
}

async function setFolded(page: Page, labels: string[]): Promise<void> {
    const ids = await Promise.all(labels.map((label) => nodeId(page, label)));
    await page.evaluate((ids) => (window as unknown as ArrowWindow).editor!.view.setFolded(ids), ids);
    await settle(page);
}

async function isFolded(page: Page, label: string): Promise<boolean> {
    const id = await nodeId(page, label);
    return page.evaluate((id) => (window as unknown as ArrowWindow).editor!.view.getFolded().includes(id), id);
}

async function pressFrom(page: Page, from: string, key: ArrowKey): Promise<string[]> {
    await selectNode(page, from);
    await page.keyboard.press(key);
    await settle(page);
    return selectedLabels(page);
}

// from を選んで 4 つのキーを 1 つずつ押し (毎回 from を選び直す)、選んだノードのラベルを比べる。null は「選択が from のまま」
async function expectKeys(page: Page, from: string, expected: Record<ArrowKey, string | null>): Promise<void> {
    const actual: Record<string, string> = {};
    const want: Record<string, string> = {};
    for (const key of Object.keys(expected) as ArrowKey[]) {
        actual[key] = (await pressFrom(page, from, key)).join();
        want[key] = expected[key] ?? from;
    }
    expect(actual, `「${from}」から押したときに選ぶノード`).toEqual(want);
}

async function expectDirections(page: Page, expected: Record<string, string>): Promise<void> {
    const actual: Record<string, string> = {};
    for (const label of Object.keys(expected)) actual[label] = await directionOf(page, label);
    expect(actual, '見本の nodeDirection (押す前の確かめ)').toEqual(expected);
}

test.describe('境目のノード: 親と兄弟は外側の向き、子は内側の向き', () => {
    test('@editor tb-with-lr-frame「実装」: ↑ 親 新機能、← 左の兄弟 設計、→ 子 フロント、↓ 右の兄弟 検証', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 新機能: 'TB', 実装: 'LR' });
        await expectKeys(page, '実装', { ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: 'フロント', ArrowDown: '検証' });
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」: ← 親 新機能、↑ 前の兄弟 (最初なので回って 実装)、↓ 子 画面、→ 後の兄弟 実装', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB' });
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: '画面', ArrowRight: '実装' });
        expect(errors).toEqual([]);
    });

    test('@editor 兄弟が 3 つの左から右の図: 最初の「設計」(上から下の枠) の ↑ は回って 検証、最後の「検証」(上から下の枠) の → は回って 設計', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_THREE);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB', 検証: 'TB' });
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowUp: '検証', ArrowDown: '画面', ArrowRight: '実装' });
        await expectKeys(page, '検証', { ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: 'E2E', ArrowRight: '設計' });
        expect(errors).toEqual([]);
    });

    test('@editor 上から下の図の最後の「検証」(左から右の枠): 押し出された後の兄弟のキー ↓ は回って 設計、→ は子 E2E', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_LAST);
        await expectDirections(page, { 新機能: 'TB', 検証: 'LR' });
        await expectKeys(page, '検証', { ArrowUp: '新機能', ArrowLeft: '実装', ArrowRight: 'E2E', ArrowDown: '設計' });
        expect(errors).toEqual([]);
    });

    test('@editor 子のない境目のノード「実装」(上から下の図の中の左から右の枠): → は何もしない、↓ は右の兄弟 検証', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_LEAF);
        await expectDirections(page, { 新機能: 'TB', 実装: 'LR' });
        await expectKeys(page, '実装', { ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: null, ArrowDown: '検証' });
        expect(errors).toEqual([]);
    });

    test('@editor 子のない境目のノード「設計」(左から右の図の中の上から下の枠): ↓ は何もしない、→ は後の兄弟 実装', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_LEAF);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB' });
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: null, ArrowRight: '実装' });
        expect(errors).toEqual([]);
    });
});

test.describe('閉じた枝の境目のノード', () => {
    test('@editor tb-with-lr-frame「実装」を閉じて → を押すと枝が開いて フロント を選ぶ', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await setFolded(page, ['実装']);
        expect(await pressFrom(page, '実装', 'ArrowRight')).toEqual(['フロント']);
        expect(await isFolded(page, '実装'), '実装 の枝は開いた').toBe(false);
        expect(errors).toEqual([]);
    });

    test('@editor tb-with-lr-frame「実装」を閉じて ↓ を押すと 検証 を選び、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await setFolded(page, ['実装']);
        expect(await pressFrom(page, '実装', 'ArrowDown')).toEqual(['検証']);
        expect(await isFolded(page, '実装'), '実装 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」を閉じて ↓ を押すと枝が開いて 画面 を選ぶ', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await setFolded(page, ['設計']);
        expect(await pressFrom(page, '設計', 'ArrowDown')).toEqual(['画面']);
        expect(await isFolded(page, '設計'), '設計 の枝は開いた').toBe(false);
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」を閉じて → を押すと 実装 を選び、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await setFolded(page, ['設計']);
        expect(await pressFrom(page, '設計', 'ArrowRight')).toEqual(['実装']);
        expect(await isFolded(page, '設計'), '設計 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });
});

test.describe('境目にいないノードは段 7 のまま', () => {
    test('@editor tb-with-lr-frame「フロント」(左から右の枠の中): ← 親 実装、↑ ↓ 兄弟 バック (端で回る)', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 実装: 'LR', フロント: 'LR' });
        await expectKeys(page, 'フロント', { ArrowLeft: '実装', ArrowUp: 'バック', ArrowDown: 'バック', ArrowRight: null });
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「画面」(上から下の枠の中): ↑ 親 設計、← → 兄弟 API (端で回る)', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await expectDirections(page, { 設計: 'TB', 画面: 'TB' });
        await expectKeys(page, '画面', { ArrowUp: '設計', ArrowLeft: 'API', ArrowRight: 'API', ArrowDown: null });
        expect(errors).toEqual([]);
    });

    test('@editor tb-with-lr-frame「設計」(上から下の範囲): ↑ 親 新機能、↓ いちばん左の子 画面、← 回って 検証、→ 実装', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 新機能: 'TB', 設計: 'TB' });
        await expectKeys(page, '設計', { ArrowUp: '新機能', ArrowDown: '画面', ArrowLeft: '検証', ArrowRight: '実装' });
        expect(errors).toEqual([]);
    });

    test('@editor direction を書かない図「設計」: ← 親 新機能、→ 子 画面、↑ ↓ 兄弟 実装 (端で回る)', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, PLAIN);
        await expectDirections(page, { 新機能: 'LR', 設計: 'LR' });
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowRight: '画面', ArrowUp: '実装', ArrowDown: '実装' });
        expect(errors).toEqual([]);
    });
});
