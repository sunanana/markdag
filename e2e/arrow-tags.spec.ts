// GUI 編集の矢印キーは、タグを題の下に 1 行ずつ並べたノードの、見えている箱の大きさで近さを比べる。
// 近さの式と来た道の決まりは、タグのない図のテストが見る。ここでは、タグで高くなった箱と relations の線で行き先が変わる図を、キーを押して見る。
// ビルドした配布物の図で動かす。先に npm run build。
// 期待は決まりから手で計算した (箱の間のすき間 + 横のずれ × 2。正面と線の先はそのまま、斜めは 1.5 倍)。箱の場所は、画面で測った図の座標 (px)
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type ArrowWindow = Window & { editorHarness: EditorHarness; editor?: MarkdagEditor };

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1400, height: 1000 });
});
test.afterEach(() => expect(errors, 'ページのエラー').toEqual([]));

const TAGS = '#owner:alice #priority:high #estimate:3d';

async function open(page: Page, source: string): Promise<void> {
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate((source) => {
        const target = window as unknown as ArrowWindow;
        const host = document.querySelector<HTMLElement>('#a') as HTMLElement;
        host.style.width = '1400px';
        host.style.height = '1000px';
        target.editor = target.editorHarness.editor.mountEditor(host, source, { mode: 'edit', animate: false });
    }, source);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
}

const selected = (page: Page): Promise<string> =>
    page.evaluate(() => {
        const selection = (window as unknown as ArrowWindow).editor!.getSelection();
        return selection.kind === 'nodes' ? selection.nodes.map((node) => node.refText).join() : selection.kind;
    });

// 選択を外してから、題を押して選ぶ
async function choose(page: Page, label: string): Promise<void> {
    await page.keyboard.press('Escape');
    await page.locator('#a .mdag-nodes .mdag-content', { hasText: label }).first().click({ position: { x: 8, y: 10 } });
    await expect.poll(() => selected(page), `「${label}」を押した`).toBe(label);
}

async function press(page: Page, from: string, key: string, to: string): Promise<void> {
    await choose(page, from);
    await page.keyboard.press(key);
    await expect.poll(() => selected(page), `「${from}」から ${key}`).toBe(to);
}

const heightOf = (page: Page, label: string): Promise<number> =>
    page.locator('#a .mdag-nodes .mdag-box', { hasText: label }).first().evaluate((box: HTMLElement) => box.offsetHeight);

test.describe('題の下に並べたタグ', () => {
    // 上から下の図。縦に並べたときは、企画 x -16..16 y 0..20、調査 x -85..-53 y 60..80、実装 x -32..0 y 60..80、テスト x 21..85 y 60..130、
    //   設計 x -85..-53 y 120..140、公開 x 37..69 y 170..190
    //   設計から →: テストは正面で 74、実装は斜めで (21 + 40 × 2) × 1.5 = 151。企画から ↓: 実装は正面で 40、テストは斜めで (40 + 5 × 2) × 1.5 = 75
    // 横に並べたときは、企画 x -16..16 y 0..20、実装 x -123..-91 y 60..80、テスト x -70..177 y 60..80、設計 x -176..-144 y 120..140
    //   設計から →: 実装は 151、テストは (74 + 40 × 2) × 1.5 = 231。企画から ↓: テストは正面で 40
    const source = (direction: string): string =>
        ['---', 'markdag:', '    direction: TB', `    tags: { direction: ${direction} }`, '---', '# 企画', '', '- 調査', '    - 設計', '- 実装', `- テスト ${TAGS}`, '    - 公開', ''].join('\n');

    test('@editor タグで高くなった箱の正面へ動く。横に並べた図とは行き先が違う', async ({ page }) => {
        await open(page, source('TB'));
        expect(await heightOf(page, 'テスト')).toBe(70);
        await press(page, '設計', 'ArrowRight', 'テスト');
        await press(page, '企画', 'ArrowDown', '実装');
        await press(page, '公開', 'ArrowUp', 'テスト');

        await open(page, source('LR'));
        expect(await heightOf(page, 'テスト')).toBe(20);
        await press(page, '設計', 'ArrowRight', '実装');
        await press(page, '企画', 'ArrowDown', 'テスト');
        await press(page, '公開', 'ArrowUp', 'テスト');
    });

    // 左から右の図。設計 --> テスト の線があるときは、調査 x 108..140 y -23..-3、公開 x 108..140 y 3..23、設計 x 208..272 y -75..-5、
    //   実装 x 208..240 y 2..22、テスト x 340..387 y 28..48
    //   テストから ←: 設計は線の先で 68 + 33 × 2 = 134、実装は斜めで (100 + 6 × 2) × 1.5 = 168。線を数えなければ、設計は 201 で、実装が近い
    // 線がなければ、テストは実装の下 (x 208..255 y 28..48) に並び、← の行き先は公開になる
    const related = (relations: string[]): string =>
        ['---', 'markdag:', ...relations, '---', '# 企画', '', '- 調査', `    - 設計 ${TAGS}`, '    - 実装', '    - テスト', '- 公開', ''].join('\n');

    test('@editor relations の線の先へ動き、線がなければ別のノードへ動く', async ({ page }) => {
        await open(page, related(['    relations:', '        depends:', '            - 設計 --> テスト']));
        expect(await heightOf(page, '設計')).toBe(70);
        await press(page, 'テスト', 'ArrowLeft', '設計');
        // 続けて反対のキーを押すと、線の先へ戻る
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => selected(page)).toBe('テスト');
        await press(page, '設計', 'ArrowDown', '実装');
        await press(page, '実装', 'ArrowRight', 'テスト');

        await open(page, related([]));
        await press(page, 'テスト', 'ArrowLeft', '公開');
        await press(page, '実装', 'ArrowDown', 'テスト');
    });
});
