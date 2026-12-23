// 選んでいるノードの開閉の丸を押して枝を開け閉めできること (縦積みと枠ごとの向きの計画、直す「選んでいる間も開閉の丸を押せるようにする」)。
// 左から右の範囲では開閉の丸の中心がノードの下線の右端で、選択の枠の右下に置く線を引く点 (とその当たり判定) が丸に重なっていた
// (公開した 0.14.1 の、向きを書かない図も同じ)。直したあとは、左から右の範囲では線を引く点が開閉の丸から離れ、
// 線を引く点の当たり判定が丸を覆わないことを見る。上から下の範囲 (子の + を丸の下へ離してある) も押せることを見る。
// 倍率は開いた直後の全体表示 (この見本では 2) と 1、plain「新機能」は 0.5 と 2 でも見る。
// 開閉の丸を持たないノードでは、線を引く点の位置が 0.14.1 のまま (選択の枠の右下の角) であることも見る。
// 配布物の markdag/core と markdag/editor を e2e/editor-harness.html で使う。先に npm run build。
// 入力の Markdown は計画の確認用の見本 (tools/samples/gui の tb-with-lr-frame、lr-with-tb-frame、plain) の写し
import { expect, test, type Page } from '@playwright/test';
import { installInkBounds, type InkWindow } from './ink-bounds';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type FoldWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
};

interface Point {
    x: number;
    y: number;
}

const VIEWPORT = { width: 1400, height: 1000 };
// 線を引く点の丸の外側の半径 (画面の px。半径 6 と太さ 2.4 の半分)
const LINK_OUTER = 6 + 2.4 / 2;
// 開閉の丸の半径 (図の px)
const FOLD_RADIUS = 6;
// 開閉の丸を持たないノードで、線を引く点の丸の中心の、ノードの箱 (view の nodeRects) の右下からのずれ (画面の px。倍率の決め方ごと)。
// 直す前の dist (0.14.1 と同じ置き方) で測った値
const NO_FOLD_LINK_OFFSET: Record<string, Point> = {
    null: { x: 8, y: 8 },
    1: { x: 6.390625, y: 6.390625 },
};

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

const TB_WITH_LR_FRAME = md([
    '---',
    'title: 上から下の図の中に左から右の枠',
    'markdag:',
    '    direction: TB',
    '    groups:',
    '        build:',
    '            label: 開発チーム',
    '            boundary: true',
    '            direction: LR',
    '---',
    '',
    '# 新機能',
    '',
    '## 設計',
    '### 画面',
    '### API',
    '### DB',
    '',
    '## 実装 %build',
    '### フロント',
    '### バック',
    '',
    '## 検証',
    '### E2E',
]);

const LR_WITH_TB_FRAME = md([
    '---',
    'title: 左から右の図の中に上から下の枠',
    'markdag:',
    '    groups:',
    '        design:',
    '            label: 設計チーム',
    '            boundary: true',
    '            direction: TB',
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
    '### バック',
]);

const PLAIN = md(['# 新機能', '', '## 設計', '### 画面', '### API', '', '## 実装']);

interface FoldCase {
    name: string;
    source: string;
    label: string;
    lr: boolean;
    note: string;
}

const FOLD_CASES: FoldCase[] = [
    { name: 'tb-with-lr-frame', source: TB_WITH_LR_FRAME, label: '実装', lr: true, note: '上から下の図の中の左から右の枠の根' },
    { name: 'lr-with-tb-frame', source: LR_WITH_TB_FRAME, label: '新機能', lr: true, note: '左から右の図のルート' },
    { name: 'plain', source: PLAIN, label: '新機能', lr: true, note: 'direction のない図のルート' },
    { name: 'plain', source: PLAIN, label: '設計', lr: true, note: 'direction のない図' },
    { name: 'tb-with-lr-frame', source: TB_WITH_LR_FRAME, label: '設計', lr: false, note: '上から下の範囲' },
];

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
    await page.evaluate(installInkBounds);
    await page.evaluate(
        ({ source, viewport }) => {
            const target = window as unknown as FoldWindow;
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
        const editor = (window as unknown as FoldWindow).editor!;
        return editor.view.getDocument()?.parsed.nodes.find((node) => node.refText === label)?.id ?? null;
    }, label);
    if (id === null) throw new Error(`「${label}」のノードがない`);
    return id;
}

// ノードの箱の矩形 (画面の座標)。view の nodeRects は図の領域の左上からの座標なので、編集の層の左上を足す
async function nodeBox(page: Page, id: number): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await page.evaluate((id) => {
        const rect = (window as unknown as FoldWindow).editor!.view.nodeRects([id]).get(id);
        const layer = document.querySelector('#a .mdag-editor');
        if (!rect || !layer) return null;
        const origin = layer.getBoundingClientRect();
        return { x: origin.x + rect.x, y: origin.y + rect.y, width: rect.width, height: rect.height };
    }, id);
    if (!box) throw new Error(`ノード ${id} の箱がない`);
    return box;
}

// 開いた直後は全体表示で、小さい図は倍率 2 になる。倍率を決めてから測るため、ノードに寄せて倍率を合わせる
async function zoomTo(page: Page, id: number, k: number): Promise<void> {
    await page.evaluate(({ id, k }) => (window as unknown as FoldWindow).editor!.view.focusNode(id, k), { id, k });
    await settle(page);
}

// ノードの箱の真ん中を押して選ぶ
async function selectNode(page: Page, id: number): Promise<void> {
    const box = await nodeBox(page, id);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await settle(page);
    const selected = await page.evaluate(() => {
        const selection = (window as unknown as FoldWindow).editor!.getSelection();
        return selection.kind === 'nodes' ? selection.nodes.map((node) => node.id) : [];
    });
    expect(selected, `ノード ${id} を選んでいる`).toEqual([id]);
}

async function foldCenter(page: Page, id: number): Promise<Point & { r: number }> {
    const at = await page.evaluate((id) => {
        const circle = document.querySelector<SVGCircleElement>(`#a circle.mdag-fold[data-id="${id}"]`);
        if (!circle) return null;
        const { left, right, top, bottom } = (window as unknown as InkWindow).inkBounds.disc(circle);
        return { x: (left + right) / 2, y: (top + bottom) / 2, r: (right - left) / 2 };
    }, id);
    if (!at) throw new Error(`ノード ${id} の開閉の丸がない`);
    return at;
}

// 点にある要素が、このノードの開閉の丸か
async function foldAtPoint(page: Page, id: number, point: Point): Promise<string> {
    return page.evaluate(
        ({ id, point }) => {
            const element = document.elementFromPoint(point.x, point.y);
            if (element instanceof SVGCircleElement && element.matches(`circle.mdag-fold[data-id="${id}"]`)) return 'fold';
            return element ? `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}` : 'null';
        },
        { id, point },
    );
}

async function isFolded(page: Page, id: number): Promise<boolean> {
    return page.evaluate((id) => (window as unknown as FoldWindow).editor!.view.getFolded().includes(id), id);
}

// 選んでいる線を引く点の丸の中心 (乗せたときの拡大を外すため、先にマウスを図の外の角へ動かす)
async function linkDot(page: Page): Promise<Point> {
    await page.mouse.move(1, 1);
    await settle(page);
    const dots = await page.evaluate(() =>
        [...document.querySelectorAll('#a circle.mdag-editor-link-dot')]
            .map((circle) => circle.getBoundingClientRect())
            .filter((rect) => rect.width > 0 && rect.height > 0)
            .map((rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })),
    );
    expect(dots, '見えている線を引く点は 1 つ').toHaveLength(1);
    return dots[0]!;
}

async function linkHandleAtPoint(page: Page, point: Point): Promise<boolean> {
    return page.evaluate((point) => document.elementFromPoint(point.x, point.y)?.closest('.mdag-editor-handle[data-handle=link]') != null, point);
}

async function expectFoldToggles(page: Page, id: number): Promise<void> {
    const center = await foldCenter(page, id);
    expect(await foldAtPoint(page, id, center), '開閉の丸の中心で押下を受けるのは開閉の丸').toBe('fold');
    expect(await isFolded(page, id), '押す前は開いている').toBe(false);
    await page.mouse.click(center.x, center.y);
    await settle(page);
    expect(await isFolded(page, id), '1 回押すと閉じる').toBe(true);
    const again = await foldCenter(page, id);
    await page.mouse.click(again.x, again.y);
    await settle(page);
    expect(await isFolded(page, id), 'もう 1 回押すと開く').toBe(false);
}

async function expectLinkDotClear(page: Page, id: number): Promise<void> {
    const fold = await foldCenter(page, id);
    const dot = await linkDot(page);
    const distance = Math.hypot(dot.x - fold.x, dot.y - fold.y);
    expect(distance, `線を引く点の中心と開閉の丸の中心の距離 (丸の半径 ${fold.r} + 点の外側の半径 ${LINK_OUTER} 以上)`).toBeGreaterThanOrEqual(fold.r + LINK_OUTER);
    expect(await linkHandleAtPoint(page, dot), '線を引く点の中心で押下を受けるのは線を引く点').toBe(true);
}

// 倍率の決め方。null は開いた直後の全体表示 (この見本はどれも小さく、上限の倍率 2 になる)
const ZOOMS: Array<{ k: number | null; title: string }> = [
    { k: null, title: '開いた直後の全体表示' },
    { k: 1, title: '倍率 1' },
];

async function prepare(page: Page, source: string, label: string, k: number | null): Promise<number> {
    await mount(page, source);
    const id = await nodeId(page, label);
    if (k !== null) await zoomTo(page, id, k);
    await selectNode(page, id);
    return id;
}

for (const zoom of ZOOMS) {
    for (const item of FOLD_CASES) {
        test(`@editor ${item.name}「${item.label}」(${item.note}、${zoom.title}) を選んでいる間に開閉の丸の中心を押すと閉じて、もう 1 回で開く`, async ({ page }) => {
            const errors = collectErrors(page);
            const id = await prepare(page, item.source, item.label, zoom.k);
            await expectFoldToggles(page, id);
            expect(errors).toEqual([]);
        });
    }

    for (const item of FOLD_CASES.filter((item) => item.lr)) {
        test(`@editor ${item.name}「${item.label}」(${item.note}、${zoom.title}) を選ぶと線を引く点が開閉の丸から離れていて、点の中心で線を引く点を押せる`, async ({ page }) => {
            const errors = collectErrors(page);
            const id = await prepare(page, item.source, item.label, zoom.k);
            const k = await page.evaluate(() => (window as unknown as FoldWindow).editor!.view.getTransform().k);
            const fold = await foldCenter(page, id);
            expect(fold.r, `開閉の丸の半径 (倍率 ${k})`).toBeCloseTo(FOLD_RADIUS * k, 0);
            await expectLinkDotClear(page, id);
            expect(errors).toEqual([]);
        });
    }

    test(`@editor plain「実装」(左から右、子のないノード、${zoom.title}) を選ぶと線を引く点は 0.14.1 と同じ選択の枠の右下の角にある`, async ({ page }) => {
        const errors = collectErrors(page);
        const id = await prepare(page, PLAIN, '実装', zoom.k);
        expect(await page.locator(`#a circle.mdag-fold[data-id="${id}"]`).count(), '子のないノードに開閉の丸はない').toBe(0);
        const dot = await linkDot(page);
        const box = await nodeBox(page, id);
        const offset = { x: dot.x - (box.x + box.width), y: dot.y - (box.y + box.height) };
        const expected = NO_FOLD_LINK_OFFSET[String(zoom.k)]!;
        expect(Math.abs(offset.x - expected.x), `横のずれ ${offset.x}`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(offset.y - expected.y), `縦のずれ ${offset.y}`).toBeLessThanOrEqual(0.5);
        expect(await linkHandleAtPoint(page, dot), '線を引く点の中心で押下を受けるのは線を引く点').toBe(true);
        expect(errors).toEqual([]);
    });
}

for (const k of [0.5, 2]) {
    test(`@editor plain「新機能」を倍率 ${k} で選んでいる間に開閉の丸の中心を押すと閉じて開き、線を引く点は丸から離れている`, async ({ page }) => {
        const errors = collectErrors(page);
        const id = await prepare(page, PLAIN, '新機能', k);
        expect(await page.evaluate(() => (window as unknown as FoldWindow).editor!.view.getTransform().k)).toBeCloseTo(k, 5);
        const fold = await foldCenter(page, id);
        expect(fold.r, `開閉の丸の半径 (倍率 ${k})`).toBeCloseTo(FOLD_RADIUS * k, 0);
        await expectLinkDotClear(page, id);
        await expectFoldToggles(page, id);
        expect(errors).toEqual([]);
    });
}
