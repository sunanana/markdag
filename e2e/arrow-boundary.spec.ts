// 向きの違う範囲 (上から下の図の中の左から右の枠と、その逆) の境目にいるノードの矢印キー。
// 行き先は、親・子・兄弟や、外側と内側の向きによらず、押した向きで見た目にいちばん近いノード。手前のノードは飛び越さず、行き先がなければ選択は変わらない。
// 閉じた枝は、どのキーでも開かない。
// 押す前に、境目のノードとその親の nodeDirection が見本の形 (外側と内側の向きが違う) になっていることを確かめる。
// 期待は要件の式から手で計算した。コメントの (すき間, 横のずれ) は、図の座標 (倍率 1 のときの px) で測った値。横のずれは上と左が負で、0 なら正面
//   近さ = (すき間 + 横のずれの大きさ × 2) × 重み。重みは、正面と線の先が 1、斜めが 1.5、ほぼ真横 (横のずれがすき間の 2 倍を超える) が 3
//   ほぼ真横で、横のずれが ← → では 50、↑ ↓ では 80 を超えるものは外れる (線の先は外れない)
//   いちばん小さい値の 1.1 倍 + 2 までは同じ近さで、線の先、中心のずれが小さいもの、上 (↑ ↓ では左) の順に選ぶ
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

test.describe('境目のノードも、押した向きでいちばん近いノードへ動く', () => {
    test('@editor tb-with-lr-frame「実装」: ↑ 新機能、→ フロント、← と ↓ は左下にあるほかの枝の DB', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 新機能: 'TB', 実装: 'LR' });
        // ↑: 新機能 (75, 2)
        // ←: DB (35, 5) が 66、設計 (81, -15) は 166。画面 と API の手前には DB がある
        // →: フロント と バック はどちらも正面ですき間 68、中心のずれも同じ 13 なので、上の フロント
        // ↓: DB (5, -35) はほぼ真横だが 80 以下なので残る。検証 は右上にあり、候補にならない
        await expectKeys(page, '実装', { ArrowUp: '新機能', ArrowLeft: 'DB', ArrowRight: 'フロント', ArrowDown: 'DB' });
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」: ← 新機能、↓ 画面。上にも右にもノードがないので ↑ と → は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB' });
        // ←: 新機能 (134, 29) は線の先。実装 (34, 99) は、横のずれが大きいので手前にあるとは数えず、ほぼ真横なので行き先にもならない
        // ↓: 画面 と API はどちらも正面ですき間 40。中心のずれ (58 と 60) が小さい 画面
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowUp: null, ArrowDown: '画面', ArrowRight: null });
        expect(errors).toEqual([]);
    });

    test('@editor 兄弟が 3 つの左から右の図: 最初の「設計」は ↓ の 画面 へだけ動き、最後の「検証」は ← 実装、↑ フロント、↓ E2E で、→ は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_THREE);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB', 検証: 'TB' });
        // ←: 親の 新機能 (134, 86) の手前に 実装 (34, 86) がある。その 実装 はほぼ真横で 50 を超えるので外れ、行き先がなくなる
        await expectKeys(page, '設計', { ArrowLeft: null, ArrowUp: null, ArrowDown: '画面', ArrowRight: null });
        // ←: 親の 新機能 (136, -34) の手前に 実装 (36, -33) がある
        // ↑: フロント が正面ですき間 33。実装 (33, -36) は (33 + 72) × 1.5 = 158
        // ↓: E2E と 手動 はどちらも正面ですき間 40、中心のずれも同じ 60 なので、左の E2E
        await expectKeys(page, '検証', { ArrowLeft: '実装', ArrowUp: 'フロント', ArrowDown: 'E2E', ArrowRight: null });
        expect(errors).toEqual([]);
    });

    test('@editor 上から下の図の最後の「検証」(左から右の枠): ↑ 新機能、→ E2E、← と ↓ は左下にあるほかの枝の フロント', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_LAST);
        await expectDirections(page, { 新機能: 'TB', 検証: 'LR' });
        // ←: フロント (34, 5) が 65、実装 (50, -15) は 121
        // →: E2E と 手動 は同じ近さ (正面ですき間 68、中心のずれ 13) なので、上の E2E
        // ↓: フロント (5, -34) はほぼ真横だが 80 以下なので残る。画面 (5, -124) は外れる
        await expectKeys(page, '検証', { ArrowUp: '新機能', ArrowLeft: 'フロント', ArrowRight: 'E2E', ArrowDown: 'フロント' });
        expect(errors).toEqual([]);
    });

    test('@editor 子のない境目のノード「実装」(上から下の図の中の左から右の枠): ↑ 新機能、← 設計、→ 検証、↓ 画面', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_LEAF);
        await expectDirections(page, { 新機能: 'TB', 実装: 'LR' });
        // ←: 設計 (34, -2) が 57、画面 (34, 18) は 105
        // →: 検証 (33, -2) が 56、E2E (34, 18) は 105
        // ↓: 画面 (18, -34) と E2E (18, 34) は同じ近さで、中心のずれも同じ 100 なので、左の 画面
        await expectKeys(page, '実装', { ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: '検証', ArrowDown: '画面' });
        expect(errors).toEqual([]);
    });

    test('@editor 子のない境目のノード「設計」(左から右の図の中の上から下の枠): ← 新機能、↓ 実装。↑ と → は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_LEAF);
        await expectDirections(page, { 新機能: 'LR', 設計: 'TB' });
        // ↓: 実装 と フロント はどちらも正面ですき間 26。中心のずれ (42 と 74) が小さい 実装
        // →: フロント (左の辺 224) は 設計 の右の辺 232 より手前から始まるので、右にあるとは数えない
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowUp: null, ArrowDown: '実装', ArrowRight: null });
        expect(errors).toEqual([]);
    });
});

test.describe('閉じた枝の境目のノード: 枝は開かず、見えているノードの中から選ぶ', () => {
    test('@editor tb-with-lr-frame「実装」を閉じて、子の並んでいた → を押すと 検証 を選び、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await setFolded(page, ['実装']);
        // 検証 (33, -2) が 56、E2E (34, 18) は 105
        expect(await pressFrom(page, '実装', 'ArrowRight')).toEqual(['検証']);
        expect(await isFolded(page, '実装'), '実装 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });

    test('@editor tb-with-lr-frame「実装」を閉じて ↓ を押すと DB を選び、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await setFolded(page, ['実装']);
        // DB (18, -35) と E2E (18, 34) は同じ近さ。中心のずれ (96 と 100) が小さい DB
        expect(await pressFrom(page, '実装', 'ArrowDown')).toEqual(['DB']);
        expect(await isFolded(page, '実装'), '実装 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」を閉じて、子の並んでいた ↓ を押すと フロント を選び、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await setFolded(page, ['設計']);
        // フロント は正面ですき間 26。実装 も正面だがすき間 39 で、手前に フロント がある
        expect(await pressFrom(page, '設計', 'ArrowDown')).toEqual(['フロント']);
        expect(await isFolded(page, '設計'), '設計 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「設計」を閉じて → を押しても、右にノードがないので動かず、枝は閉じたまま', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await setFolded(page, ['設計']);
        expect(await pressFrom(page, '設計', 'ArrowRight')).toEqual(['設計']);
        expect(await isFolded(page, '設計'), '設計 の枝は閉じたまま').toBe(true);
        expect(errors).toEqual([]);
    });
});

test.describe('境目にいないノードも、同じ決め方で動く', () => {
    test('@editor tb-with-lr-frame「フロント」(左から右の枠の中): ← 実装、↓ バック、↑ と → は枠の外の 新機能 と 検証', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 実装: 'LR', フロント: 'LR' });
        // ↑: 新機能 (62, -18) が 146。検証 (2, 33) はほぼ真横で 206
        // →: 検証 (33, -2) が 56、E2E (34, 18) は 105
        // ↓: バック が正面ですき間 6
        await expectKeys(page, 'フロント', { ArrowLeft: '実装', ArrowUp: '新機能', ArrowDown: 'バック', ArrowRight: '検証' });
        expect(errors).toEqual([]);
    });

    test('@editor lr-with-tb-frame「画面」(上から下の枠の中): ↑ 設計、→ API、← と ↓ は枠の外の 新機能 と フロント', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, LR_WITH_TB_FRAME);
        await expectDirections(page, { 設計: 'TB', 画面: 'TB' });
        // 4 つとも正面。↓ は フロント がすき間 26 で、実装 (39) の手前にある
        await expectKeys(page, '画面', { ArrowUp: '設計', ArrowLeft: '新機能', ArrowRight: 'API', ArrowDown: 'フロント' });
        expect(errors).toEqual([]);
    });

    test('@editor tb-with-lr-frame「設計」(上から下の範囲): ↑ 新機能、↓ 真下の子 API、← 左下の子 画面、→ 実装', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, TB_WITH_LR_FRAME);
        await expectDirections(page, { 新機能: 'TB', 設計: 'TB' });
        // ↑: 新機能 (40, 183) はほぼ真横だが、線の先なので外れない
        // ↓: 3 つの子のうち、正面にあるのは API (すき間 40) だけ。画面 (40, -15) は 69
        // ←: 左にあるのは 画面 (15, 40) だけ。ほぼ真横だが 50 以下なので残る
        // →: DB (23, 40) の 154 と 実装 (81, 15) の 166 は同じ近さ。中心のずれ (60 と 35) が小さい 実装
        await expectKeys(page, '設計', { ArrowUp: '新機能', ArrowDown: 'API', ArrowLeft: '画面', ArrowRight: '実装' });
        expect(errors).toEqual([]);
    });

    test('@editor direction を書かない図「設計」: ← 新機能、→ 画面、↓ 実装。上にノードがないので ↑ は動かない', async ({ page }) => {
        const errors = collectErrors(page);
        await mount(page, PLAIN);
        await expectDirections(page, { 新機能: 'LR', 設計: 'LR' });
        // →: 画面 と API は同じ近さ (正面ですき間 68、中心のずれ 13) なので、上の 画面
        await expectKeys(page, '設計', { ArrowLeft: '新機能', ArrowRight: '画面', ArrowUp: null, ArrowDown: '実装' });
        expect(errors).toEqual([]);
    });
});
