// 道具箱の「向き」で図全体の向き (markdag.direction) を変えたあと、図の全体が見えるよう全体表示し直すこと (縦積みと枠ごとの向きの計画、
// 関門 7/13 の答え c)。全体表示し直した位置は道具箱のズームリセットと同じ (GUI 編集では道具箱と左の隅のセグメントを避けた所)。
// 変える前に見る人が図を動かしていても全体表示し直す。グループの向き (帯の「向き」) を変えたときは全体表示し直さず、表示位置はそのまま。
// 図全体の向きの変更を元に戻す / やり直す (⌘Z / ⌘⇧Z) も全体表示し直し、グループの向きの変更を元に戻しても表示位置はそのまま (AI の既定)。
// 向きを変える操作の UI (押すたびの切り替え) には寄らないよう、道具箱で向きを変える手順は changeDirectionFromToolbox の 1 つにまとめる。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build。
// 入力の Markdown は計画の確認用の見本 (tools/samples/gui の marks-only、group-direction) の写し
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type RefitWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

interface Transform {
    x: number;
    y: number;
    k: number;
}

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

const VIEWPORT = { width: 1400, height: 1000 };
// 表示位置を同じとみなす幅 (平行移動は画面の px、倍率はそのまま)
const MOVE_TOLERANCE = 0.5;
const SCALE_TOLERANCE = 0.001;
// 図の外接矩形が領域に収まっているとみなす幅 (画面の px。線の太さと丸めの分)
const BOX_TOLERANCE = 1;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const BODY = ['# 新機能', '', '## 設計 %design', '### 画面', '### API', '', '## 実装 %build', '### フロント'];

// marks-only の写し。左から右から変える場合は direction を LR にした
const MARKS_ONLY_LR = md(['---', 'markdag:', '    direction: LR', '---', '', ...BODY]);
const MARKS_ONLY_TB = md(['---', 'markdag:', '    direction: TB', '---', '', ...BODY]);

const GROUP_DIRECTION = md([
    '---',
    'title: 親を含むグループの向きを変える',
    'markdag:',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            boundary: true',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計 %design',
    '### 画面',
    '### API',
    '',
    '## 実装',
    '### フロント',
]);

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
            const target = window as unknown as RefitWindow;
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

async function transform(page: Page): Promise<Transform> {
    return page.evaluate(() => (window as unknown as RefitWindow).editor!.view.getTransform());
}

async function written(page: Page): Promise<string | null> {
    return page.evaluate(() => (window as unknown as RefitWindow).editor!.view.getDocument()?.model.direction ?? null);
}

function expectSameTransform(actual: Transform, expected: Transform, what: string): void {
    expect(Math.abs(actual.x - expected.x), `${what}: x (${actual.x} と ${expected.x})`).toBeLessThanOrEqual(MOVE_TOLERANCE);
    expect(Math.abs(actual.y - expected.y), `${what}: y (${actual.y} と ${expected.y})`).toBeLessThanOrEqual(MOVE_TOLERANCE);
    expect(Math.abs(actual.k - expected.k), `${what}: 倍率 (${actual.k} と ${expected.k})`).toBeLessThanOrEqual(SCALE_TOLERANCE);
}

// 道具箱で図全体の向きを変える。向きを変える UI が変わったら、ここだけを差し替える。
// 「向き」は押すたびに切り替わる (関門 10/13 の答え)。今の向き (書いていなければ左から右) が next でないときだけ 1 回押す
async function changeDirectionFromToolbox(page: Page, next: 'LR' | 'TB'): Promise<void> {
    if (((await written(page)) ?? 'LR') !== next) await page.locator('#a .mdag-editor-toolbox button[data-tool="direction"]').click();
    await settle(page);
    // 選択肢を開いたままにしない (ホバーで開いた選択肢がズームリセットの押下を邪魔しないよう、マウスを図の外の角へ動かす)
    await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
    await settle(page);
}

// 見る人が図を動かした (平行移動と縮小)
async function moveAway(page: Page): Promise<void> {
    await page.evaluate(() => {
        const view = (window as unknown as RefitWindow).editor!.view;
        view.zoomBy(0.6, { x: 300, y: 200 });
        view.panBy(-250, 180);
    });
    await settle(page);
}

// 道具箱のズームリセットを押したときの表示位置 (押して測る)
async function fitTransform(page: Page): Promise<Transform> {
    await page.locator('#a .mdag-editor-toolbox button[data-tool="fit"]').click();
    await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
    await settle(page);
    return transform(page);
}

// 図の外接矩形 (見えているノードの箱と枠) と、図の領域から道具箱の側を除いた所 (画面の座標)
async function boxes(page: Page): Promise<{ content: Box; area: Box }> {
    const measured = await page.evaluate(() => {
        const layer = document.querySelector('#a .mdag-editor');
        const toolbox = document.querySelector('#a .mdag-editor-toolbox');
        if (!layer || !toolbox) return null;
        const area = layer.getBoundingClientRect();
        // ノードは view の nodeRects (箱の矩形。図の領域の左上からの座標) を使う (ノードの要素の外接矩形は見えない子要素で広がることがある)
        const nodes = [...(window as unknown as RefitWindow).editor!.view.nodeRects().values()].map((rect) => ({
            left: area.left + rect.x,
            top: area.top + rect.y,
            right: area.left + rect.x + rect.width,
            bottom: area.top + rect.y + rect.height,
        }));
        const frames = [...document.querySelectorAll('#a rect.mdag-frame')].map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
        const rects = [...nodes, ...frames];
        if (rects.length === 0) return null;
        return {
            content: {
                left: Math.min(...rects.map((rect) => rect.left)),
                top: Math.min(...rects.map((rect) => rect.top)),
                right: Math.max(...rects.map((rect) => rect.right)),
                bottom: Math.max(...rects.map((rect) => rect.bottom)),
            },
            area: { left: toolbox.getBoundingClientRect().right, top: area.top, right: area.right, bottom: area.bottom },
        };
    });
    if (!measured) throw new Error('図の要素か道具箱がない');
    return measured;
}

async function expectWholeVisible(page: Page, what: string): Promise<void> {
    const { content, area } = await boxes(page);
    const detail = `${what}: 図 ${JSON.stringify(content)}、領域 ${JSON.stringify(area)}`;
    expect(content.left, `${detail} の左`).toBeGreaterThanOrEqual(area.left - BOX_TOLERANCE);
    expect(content.top, `${detail} の上`).toBeGreaterThanOrEqual(area.top - BOX_TOLERANCE);
    expect(content.right, `${detail} の右`).toBeLessThanOrEqual(area.right + BOX_TOLERANCE);
    expect(content.bottom, `${detail} の下`).toBeLessThanOrEqual(area.bottom + BOX_TOLERANCE);
}

// 全体表示し直していること。図の全体が道具箱を除いた領域に収まり、ズームリセットを押しても表示位置が変わらない
async function expectRefitted(page: Page, what: string): Promise<void> {
    await expectWholeVisible(page, what);
    const now = await transform(page);
    expectSameTransform(await fitTransform(page), now, `${what} の表示位置とズームリセットの表示位置`);
}

// グループの枠の名前を押してグループを選ぶ
async function selectGroup(page: Page, group: string): Promise<void> {
    const box = await page.locator(`#a .mdag-frame-label[data-group="${group}"]`).boundingBox();
    if (!box) throw new Error(`グループ ${group} の枠の名前がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    const selection = await page.evaluate(() => (window as unknown as RefitWindow).editor!.getSelection());
    expect(selection.kind, `グループ ${group} を選んでいる`).toBe('group');
}

// 選んでいるグループの向きを帯の「向き」で変える。「向き」は押すたびに切り替わる (関門 13/13 の答え)。
// 呼ぶ所は、外側 (左から右) から受け継いだ向きの逆 (上から下) にするときだけなので、1 回押す
async function changeGroupDirection(page: Page, next: 'LR' | 'TB'): Promise<void> {
    if (next !== 'TB') throw new Error('外側 (左から右) と違う向き (TB) にするときだけ使う');
    await page.locator('#a .mdag-editor-bar-button[data-command="group-direction"]').click();
    await settle(page);
}

async function groupDirection(page: Page, group: string): Promise<string | null> {
    return page.evaluate((group) => (window as unknown as RefitWindow).editor!.view.getDocument()?.model.groups.find((item) => item.id === group)?.direction ?? null, group);
}

test('@editor marks-only を道具箱の向きで左から右から上から下に変えると、全体表示し直す', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, MARKS_ONLY_LR);
    await changeDirectionFromToolbox(page, 'TB');
    expect(await written(page), '図全体の向きが上から下').toBe('TB');
    await expectRefitted(page, '上から下に変えた直後');
    expect(errors).toEqual([]);
});

test('@editor marks-only を道具箱の向きで上から下から左から右に戻すと、全体表示し直す', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, MARKS_ONLY_TB);
    await changeDirectionFromToolbox(page, 'LR');
    expect(await written(page), '図全体の向きが左から右').toBe('LR');
    await expectRefitted(page, '左から右に変えた直後');
    expect(errors).toEqual([]);
});

test('@editor 図を動かしてから道具箱の向きで変えても、全体表示し直す', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, MARKS_ONLY_LR);
    await moveAway(page);
    const moved = await transform(page);
    await changeDirectionFromToolbox(page, 'TB');
    expect(await written(page), '図全体の向きが上から下').toBe('TB');
    const after = await transform(page);
    expect(Math.abs(after.x - moved.x) > MOVE_TOLERANCE || Math.abs(after.y - moved.y) > MOVE_TOLERANCE || Math.abs(after.k - moved.k) > SCALE_TOLERANCE, '動かした表示位置のままではない').toBe(true);
    await expectRefitted(page, '動かしてから上から下に変えた直後');
    expect(errors).toEqual([]);
});

test('@editor グループの向きを変えても全体表示し直さず、表示位置はそのまま', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, GROUP_DIRECTION);
    await selectGroup(page, 'design');
    const before = await transform(page);
    await changeGroupDirection(page, 'TB');
    expect(await groupDirection(page, 'design'), 'グループ design の向きが上から下').toBe('TB');
    expectSameTransform(await transform(page), before, 'グループの向きを変える前と後');
    expect(errors).toEqual([]);
});

test('@editor 図全体の向きの変更を元に戻す / やり直すと、そのたびに全体表示し直す', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, MARKS_ONLY_LR);
    await changeDirectionFromToolbox(page, 'TB');
    expect(await written(page), '図全体の向きが上から下').toBe('TB');

    await moveAway(page);
    await page.keyboard.press('Meta+KeyZ');
    await settle(page);
    expect(await written(page), '元に戻すと左から右').toBe('LR');
    await expectRefitted(page, '元に戻した直後');

    await moveAway(page);
    await page.keyboard.press('Meta+Shift+KeyZ');
    await settle(page);
    expect(await written(page), 'やり直すと上から下').toBe('TB');
    await expectRefitted(page, 'やり直した直後');
    expect(errors).toEqual([]);
});

test('@editor グループの向きの変更を元に戻しても、表示位置はそのまま', async ({ page }) => {
    const errors = collectErrors(page);
    await mount(page, GROUP_DIRECTION);
    await selectGroup(page, 'design');
    await changeGroupDirection(page, 'TB');
    expect(await groupDirection(page, 'design'), 'グループ design の向きが上から下').toBe('TB');
    await moveAway(page);
    const before = await transform(page);
    await page.keyboard.press('Meta+KeyZ');
    await settle(page);
    expect(await groupDirection(page, 'design'), '元に戻すと向きを書かない').toBe(null);
    expectSameTransform(await transform(page), before, 'グループの向きの変更を元に戻す前と後');
    expect(errors).toEqual([]);
});
