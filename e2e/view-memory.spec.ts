// 図を捨てたあとに、図の外の要素 (図を置いた要素、document、window) のリスナーと、図そのものが残らないこと。
// 図を置いた要素はアプリのもので、図を捨てても残る。そこに外し忘れたリスナーがあると、捨てた図が丸ごとメモリに残る。
// render と mountEditor の両方を、ビルドした配布物で確かめる (先に npm run build)
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram } from '../src/core';
import type { MarkdagEditor } from '../src/editor';
import type { EditorHarness } from './editor-harness';

type Kind = 'render' | 'mountEditor';

interface MemoryWindow extends Window {
    editorHarness: EditorHarness;
    made: MarkdagDiagram | MarkdagEditor | null;
    // 今付いているリスナー (「相手 種類」)。recordListeners が置く
    liveListeners: () => string[];
    startRecording: () => void;
    views: WeakRef<object>[];
}

const KINDS: Kind[] = ['render', 'mountEditor'];
const HOST = '#a';
const SOURCE = `---
markdag:
    relations:
        depends:
            - 調べる/比較 --> 作る/画面
    groups:
        team:
            label: チーム
---

# 計画

## 調べる %team
- 聞き取り
    > 詳細の 1 行目
- 比較

## 作る
- 画面
- 保存
`;

test.beforeAll(() => {
    for (const file of ['core.js', 'editor.js', 'markdag.wasm']) {
        if (!existsSync(join(resolve('dist'), file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
});

// 図を置く要素、document、window に付けたリスナーを、外れるまで控える。
// ページのスクリプトより先に差し替え、控えるのは startRecording のあとに付いたものだけにする (開発サーバーのリスナーを数えない)
function recordListeners(): void {
    interface Entry {
        target: string;
        type: string;
        capture: boolean;
        listener: unknown;
    }
    const live = new Set<Entry>();
    let recording = false;
    const nameOf = (target: EventTarget): string | null => {
        if (target === window) return 'window';
        if (target === document) return 'document';
        return target instanceof Element && target.id === 'a' ? 'root' : null;
    };
    const captureOf = (options: unknown): boolean => (typeof options === 'object' && options !== null ? Boolean((options as AddEventListenerOptions).capture) : Boolean(options));
    const find = (target: string, type: string, listener: unknown, capture: boolean): Entry | undefined =>
        [...live].find((entry) => entry.target === target && entry.type === type && entry.listener === listener && entry.capture === capture);
    const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
    EventTarget.prototype.addEventListener = function (this: EventTarget | undefined, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
        // 修飾なしの addEventListener(…) は this がないので、window とみなす
        const self = this ?? window;
        const target = nameOf(self);
        const { signal, once } = typeof options === 'object' ? options : {};
        if (recording && target !== null && listener !== null && !signal?.aborted && !find(target, type, listener, captureOf(options))) {
            const entry: Entry = { target, type, capture: captureOf(options), listener };
            live.add(entry);
            const forget = (): boolean => live.delete(entry);
            if (signal) add.call(signal, 'abort', forget, { once: true });
            if (once) add.call(self, type, forget, { once: true, capture: entry.capture });
        }
        return add.call(self, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (this: EventTarget | undefined, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
        const self = this ?? window;
        const target = nameOf(self);
        const entry = target === null ? undefined : find(target, type, listener, captureOf(options));
        if (entry) live.delete(entry);
        return remove.call(self, type, listener, options);
    };
    Object.assign(window, {
        startRecording: () => (recording = true),
        liveListeners: () => [...live].map((entry) => `${entry.target} ${entry.type}`).sort(),
    });
}

async function open(page: Page): Promise<void> {
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(() => ((window as unknown as MemoryWindow).views = []));
}

const mount = (page: Page, kind: Kind): Promise<void> =>
    page.evaluate(
        ({ host, kind, source }) => {
            const target = window as unknown as MemoryWindow;
            const { core, editor } = target.editorHarness;
            const root = document.querySelector<HTMLElement>(host)!;
            target.made = kind === 'render' ? core.render(root, source, { animate: false }) : editor.mountEditor(root, source, { animate: false, mode: 'switch' });
        },
        { host: HOST, kind, source: SOURCE },
    );

// 選択子に当たる要素のうち、いちばん手前に出ている点。線は途中の点、そのほかは中心を見る
async function pointOn(page: Page, selector: string): Promise<{ x: number; y: number }> {
    const found = await page.waitForFunction((selector) => {
        for (const element of document.querySelectorAll(selector)) {
            const { left, top, width, height } = element.getBoundingClientRect();
            const points = [{ x: left + width / 2, y: top + height / 2 }];
            if (element instanceof SVGPathElement) {
                const matrix = element.getScreenCTM()!;
                for (let step = 1; step < 20; step++) points.push(element.getPointAtLength((element.getTotalLength() * step) / 20).matrixTransform(matrix));
            }
            const point = points.find(({ x, y }) => element.contains(document.elementFromPoint(x, y)));
            if (point) return { x: point.x, y: point.y };
        }
        return null;
    }, `${HOST} ${selector}`);
    return (await found.jsonValue())!;
}

// 図の領域の中の、ノードも線もボタンもない点
async function blankPoint(page: Page): Promise<{ x: number; y: number }> {
    const found = await page.waitForFunction((host) => {
        const { left, top, right, bottom } = document.querySelector(host)!.getBoundingClientRect();
        const isBlank = (x: number, y: number): boolean => document.elementFromPoint(x, y)?.matches('.mdag-viewport, .mdag-pan, .mdag-canvas, .mdag-ground, .mdag-nodes') ?? false;
        for (let y = bottom - 60; y > top + 60; y -= 20) {
            for (let x = right - 120; x > left + 60; x -= 20) if (isBlank(x, y) && isBlank(x + 40, y + 20)) return { x, y };
        }
        return null;
    }, HOST);
    return (await found.jsonValue())!;
}

const clickOn = async (page: Page, selector: string): Promise<void> => {
    const { x, y } = await pointOn(page, selector);
    await page.mouse.click(x, y);
};

const dragBlank = async (page: Page): Promise<void> => {
    const { x, y } = await blankPoint(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 20, { steps: 4 });
    await page.mouse.up();
};

// リスナーを付けたり外したりする操作を 1 とおり行い、検索を開いたままにする。操作が図に届いたことも見る
async function operate(page: Page, kind: Kind): Promise<void> {
    const host = page.locator(HOST);
    const nodes = host.locator('.mdag-node').filter({ visible: true });
    const all = await nodes.count();

    await clickOn(page, '.mdag-edge-hit');
    await expect(host).toHaveAttribute('data-edge-selected');
    await page.evaluate(() => (window as unknown as MemoryWindow).made!.view.selectEdge(null));
    await page.evaluate(() => (window as unknown as MemoryWindow).made!.view.selectGroup('team'));

    await clickOn(page, '.mdag-fold');
    await expect.poll(() => nodes.count()).toBeLessThan(all);
    await page.evaluate(() => (window as unknown as MemoryWindow).made!.view.expandAll());
    await expect(nodes).toHaveCount(all);

    await clickOn(page, '.mdag-note-mark');
    await expect(host.locator('.mdag-popover')).toBeVisible();
    await dragBlank(page);
    await page.evaluate(() => (window as unknown as MemoryWindow).made!.view.zoomBy(1.2, { x: 200, y: 200 }));

    if (kind === 'render') {
        for (const interaction of ['edit', 'view'] as const) {
            await page.evaluate((interaction) => (window as unknown as MemoryWindow).made!.view.setOptions({ interaction }), interaction);
        }
    } else {
        await page.evaluate(() => ((window as unknown as MemoryWindow).made as MarkdagEditor).setMode('edit'));
        await expect(host).toHaveAttribute('data-editor-mode', 'edit');
        await dragBlank(page);
        await clickOn(page, '.mdag-node .mdag-box');
        await expect(host.locator('.mdag-node[data-selected]')).toHaveCount(1);
    }

    const { x, y } = await blankPoint(page);
    await page.mouse.move(x, y);
    await page.keyboard.press('ControlOrMeta+f');
    await expect(host.locator('.mdag-search')).toBeVisible();
    await page.keyboard.type('画面');
    await expect(host.locator('.mdag-search-name').first()).toBeVisible();
}

for (const kind of KINDS) {
    test(`${kind} の図を使ってから捨てると、図を置いた要素と document と window にリスナーが残らない`, async ({ page }) => {
        await page.addInitScript(recordListeners);
        await open(page);
        await page.evaluate(() => (window as unknown as MemoryWindow).startRecording());
        await mount(page, kind);
        await operate(page, kind);
        // 控えが働いていることの確かめ
        const before = await page.evaluate(() => (window as unknown as MemoryWindow).liveListeners());
        expect(before).toEqual(expect.arrayContaining(['document keydown', 'root pointermove']));

        await page.evaluate(() => (window as unknown as MemoryWindow).made!.destroy());
        // ドラッグのあとのクリックを止めるリスナーのように、すぐあとのタイマーで外れるものは待つ
        await expect.poll(() => page.evaluate(() => (window as unknown as MemoryWindow).liveListeners())).toEqual([]);
    });

    test(`${kind} の図を同じ要素で作って捨てるのを繰り返しても、捨てた図がメモリに残らない`, async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'ガベージコレクションのあとの弱い参照の片付きを、同じ条件で待てるのが chromium だけのため');
        await open(page);
        for (let round = 0; round < 5; round++) {
            await mount(page, kind);
            await page.evaluate(async (host) => {
                const target = window as unknown as MemoryWindow;
                await new Promise((done) => requestAnimationFrame(done));
                document.querySelector(host)!.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, bubbles: true }));
                target.views.push(new WeakRef(target.made!.view));
                target.made!.destroy();
                target.made = null;
            }, HOST);
        }
        expect(await page.evaluate(() => (window as unknown as MemoryWindow).views.length)).toBe(5);

        // 集める時機はずれるので、0 になるか上限の回数になるまで、間を置いて集め直す
        let left = 5;
        for (let attempt = 0; attempt < 10 && left > 0; attempt++) {
            await page.waitForTimeout(200);
            await page.requestGC();
            left = await page.evaluate(() => (window as unknown as MemoryWindow).views.filter((view) => view.deref()).length);
        }
        expect(left).toBe(0);
    });
}
