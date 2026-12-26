// CSS の transform か zoom で大きさの変わった親の中の図で、図と検索の位置の計算が合うこと。
// 画面の px (getBoundingClientRect) と、図の要素の中の px (transform、offsetWidth、panBy) は、親の倍率のぶん大きさが違う。
// 図の外へ答える値 (nodeRects など) と受け取る値 (margin、gap) は、どれも図の要素の中の px
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, OverlayPlacement, RenderOptions } from '../src/index';
import type { Harness } from './harness';

type ScaledWindow = Window & { harness: Harness; diagram: MarkdagDiagram; swap: () => void };

const PARENTS = [
    { name: 'transform: scale(.5)', style: { transform: 'scale(.5)', transformOrigin: '0 0' }, scale: 0.5 },
    { name: 'zoom: .5', style: { zoom: '.5' }, scale: 0.5 },
    { name: 'transform: scale(1.5)', style: { transform: 'scale(1.5)', transformOrigin: '0 0' }, scale: 1.5 },
] as const;
const PLAIN = { name: '縮めない', style: {}, scale: 1 } as const;

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
});

test.afterEach(() => expect(errors).toEqual([]));

// 図を置く要素を、指定の見た目の親の中へ移して描く。何度呼んでもよい
async function draw(page: Page, markdown: string, parent: { style: Record<string, string> }, options: RenderOptions = {}, size: { width: number; height: number } = { width: 1000, height: 600 }): Promise<void> {
    await page.evaluate(
        async ({ markdown, style, options, size }) => {
            const target = window as unknown as ScaledWindow;
            target.diagram?.destroy();
            document.body.replaceChildren();
            const parent = document.createElement('div');
            Object.assign(parent.style, { width: 'fit-content', ...style });
            const host = document.createElement('div');
            host.id = 'figure';
            Object.assign(host.style, { width: `${size.width}px`, height: `${size.height}px` });
            parent.append(host);
            document.body.append(parent);
            target.diagram = target.harness.markdag.render(host, markdown, { animate: false, ...options });
            await document.fonts.ready;
            for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
        },
        { markdown, style: parent.style as Record<string, string>, options, size },
    );
}

// 根 1、章 10、項目 290 の 301 ノード。項目は縦に長く並ぶ
const LONG = ['# 図', ...Array.from({ length: 10 }, (_, section) => [`## 章 ${section}`, ...Array.from({ length: 29 }, (_, item) => `- 項目 ${section}-${item}`)]).flat()].join('\n');

const FEATURES = `---
markdag:
    groups:
        team:
            label: チーム
            color: "#3366cc"
            boundary: true
---

# 計画

- 甲 の 仕事 %team
    > 詳細の 1 行目
    > 詳細の 2 行目
- 乙 の 仕事 %team
- 丙 の 仕事
    - 丁 の 仕事
`;

for (const parent of PARENTS) {
    test.describe(`${parent.name} の親の中 @scaled-parent`, () => {
        test('300 ノードへ ensureVisible すると、書いた順でも、離れたノードへ飛ぶ順でも、余白を残して画面に入る @scaled-parent', async ({ page }) => {
            await draw(page, LONG, parent);
            const missed = await page.evaluate((scale) => {
                const { view } = (window as unknown as ScaledWindow).diagram;
                view.setTransform({ x: 40, y: 40, k: 1 });
                const missed: Array<{ id: number; edges: number[] }> = [];
                // 隣のノードへは少ししか動かず、px の取り違えが余白に隠れる。301 と互いに素な刻みで、全部のノードへ大きく飛ぶ順でも移る
                const order = [1, 97].flatMap((step) => Array.from({ length: 301 }, (_, index) => ((index * step) % 301) + 1));
                for (const id of order) {
                    view.ensureVisible(id);
                    const area = document.querySelector('.mdag-viewport')?.getBoundingClientRect();
                    const box = document.querySelector(`.mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect();
                    if (!area || !box) throw new Error(`ノード ${id} がない`);
                    // 図の領域の辺からの余白 (図の要素の中の px)。ノードが領域より小さいので、4 辺とも 24 以上になる
                    const edges = [box.left - area.left, box.top - area.top, area.right - box.right, area.bottom - box.bottom].map((edge) => edge / scale);
                    if (edges.some((edge) => edge < 23.9)) missed.push({ id, edges });
                }
                return missed;
            }, parent.scale);
            expect(missed).toEqual([]);
        });

        test('高さに端数のある図で、24000px 以上先のノードへ 1 回で移っても、余白が margin のとおりになる @scaled-parent', async ({ page }) => {
            const far = ['# 図', ...Array.from({ length: 1200 }, (_, item) => `- 項目 ${item}`)].join('\n');
            await draw(page, far, parent, {}, { width: 1000, height: 300.375 });
            const result = await page.evaluate((scale) => {
                const { view } = (window as unknown as ScaledWindow).diagram;
                const measure = (id: number): { above: number; below: number } => {
                    const area = document.querySelector('.mdag-viewport')?.getBoundingClientRect() as DOMRect;
                    const box = document.querySelector(`.mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect() as DOMRect;
                    return { above: (box.top - area.top) / scale, below: (area.bottom - box.bottom) / scale };
                };
                view.setTransform({ x: 40, y: 0, k: 1 });
                view.ensureVisible(2, 40);
                const start = measure(2);
                const distance = measure(1201).above;
                view.ensureVisible(1201, 40);
                return { start, distance, end: measure(1201) };
            }, parent.scale);
            // Firefox は矩形を 1/60px の刻みで答えるので、低い図では倍率に 1 万分の 1 ほどの誤差が出て、遠くへ移るほど余白に効く
            expect(Math.abs(result.start.above - 40)).toBeLessThan(2);
            expect(result.distance).toBeGreaterThan(24000);
            expect(Math.abs(result.end.below - 40)).toBeLessThan(2);
        });

        test('検索で全部の一致へ順に移ると、どれも画面に入り、検索バーに隠れない。一覧の高さの上限は縮めない図と同じ @scaled-parent', async ({ page }) => {
            test.setTimeout(60_000);
            const search = async (style: { style: Record<string, string> }): Promise<{ count: number; missed: string[]; listHeight: string }> => {
                await draw(page, LONG, style);
                await page.locator('.mdag-viewport').hover();
                await page.keyboard.press('ControlOrMeta+f');
                await page.keyboard.type('項目');
                await expect(page.locator('.mdag-search-count')).toContainText('/ 290');
                return page.evaluate(() => {
                    const input = document.querySelector('.mdag-search-input') as HTMLInputElement;
                    const missed: string[] = [];
                    const seen = new Set<string>();
                    for (let step = 0; step < 290; step += 1) {
                        const box = document.querySelector('.mdag-node[data-search-current] .mdag-box')?.getBoundingClientRect() as DOMRect;
                        const name = document.querySelector('.mdag-node[data-search-current] .mdag-content')?.textContent ?? '';
                        const area = document.querySelector('.mdag-viewport')?.getBoundingClientRect() as DOMRect;
                        const bar = document.querySelector('.mdag-search')?.getBoundingClientRect() as DOMRect;
                        const inside = box.left >= area.left - 0.1 && box.top >= area.top - 0.1 && box.right <= area.right + 0.1 && box.bottom <= area.bottom + 0.1;
                        const covered = box.left < bar.right - 0.1 && bar.left < box.right - 0.1 && box.top < bar.bottom - 0.1 && bar.top < box.bottom - 0.1;
                        if (!inside || covered) missed.push(name);
                        seen.add(name);
                        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                    }
                    return { count: seen.size, missed, listHeight: (document.querySelector('.mdag-search-list') as HTMLElement).style.maxHeight };
                });
            };
            const plain = await search(PLAIN);
            const scaled = await search(parent);
            expect(plain).toEqual({ count: 290, missed: [], listHeight: plain.listHeight });
            expect(scaled).toEqual(plain);
        });

        test('高さに端数のある図で、24000px 以上先の一致へ移っても画面に入る @scaled-parent', async ({ page }) => {
            const far = ['# 図', '- 印 始め', ...Array.from({ length: 1200 }, (_, item) => `- 項目 ${item}`), '- 印 終わり'].join('\n');
            await draw(page, far, parent, {}, { width: 1000, height: 300.375 });
            await page.evaluate(() => {
                const { view } = (window as unknown as ScaledWindow).diagram;
                view.setTransform({ x: 40, y: 0, k: 1 });
                view.ensureVisible(2);
            });
            await page.locator('.mdag-viewport').hover();
            await page.keyboard.press('ControlOrMeta+f');
            await page.keyboard.type('印');
            await page.keyboard.press('Enter');
            const place = await page.evaluate(() => {
                const area = document.querySelector('.mdag-viewport')?.getBoundingClientRect() as DOMRect;
                const box = document.querySelector('.mdag-node[data-search-current] .mdag-box')?.getBoundingClientRect() as DOMRect;
                return { name: document.querySelector('.mdag-node[data-search-current] .mdag-content')?.textContent, above: box.top - area.top, below: area.bottom - box.bottom };
            });
            expect(place.name).toBe('印 終わり');
            expect(place.above).toBeGreaterThanOrEqual(0);
            expect(place.below).toBeGreaterThanOrEqual(0);
        });

        test('nodeRects は、縮めない図の答えと 0.5px 以内で同じ @scaled-parent', async ({ page }) => {
            // WebKit は zoom の中で、幅に端数のある要素の offsetWidth を 1 小さく答えることがあり、列の位置そのものが 1px 変わる。
            // ここで比べたいのは矩形の読み方なので、箱の幅を整数にそろえる
            await page.addStyleTag({ content: '.mdag-node .mdag-content { width: 100px; }' });
            const read = async (style: { style: Record<string, string> }) => {
                await draw(page, FEATURES, style);
                return page.evaluate(() => {
                    const { view } = (window as unknown as ScaledWindow).diagram;
                    view.setTransform({ x: 60, y: 80, k: 1.25 });
                    return [...view.nodeRects()].map(([id, { x, y, width, height }]) => [id, x, y, width, height]);
                });
            };
            const plain = await read(PLAIN);
            const scaled = await read(parent);
            expect(scaled.map(([id]) => id)).toEqual(plain.map(([id]) => id));
            for (const [index, values] of scaled.entries()) {
                for (const [at, value] of values.entries()) expect(Math.abs((value ?? 0) - (plain[index]?.[at] ?? 0)), `ノード ${values[0]} の ${at} 番目`).toBeLessThanOrEqual(0.5);
            }
        });

        test('重ね置きと詳細の吹き出しが、相手のノードの位置に出る @scaled-parent', async ({ page }) => {
            await draw(page, FEATURES, parent);
            const result = await page.evaluate(async () => {
                const { view } = (window as unknown as ScaledWindow).diagram;
                view.setTransform({ x: 160, y: 140, k: 1.25 });
                const attach = (place: string, target: { node: number } | { group: string }): HTMLElement => {
                    const element = document.createElement('div');
                    if (place === 'top' || place === 'right') Object.assign(element.style, { width: '40px', height: '20px' });
                    view.attachOverlay(element, { target, place: place as never, gap: 10 });
                    return element;
                };
                const of = (element: Element | null | undefined) => {
                    const { left, top, right, bottom } = element?.getBoundingClientRect() as DOMRect;
                    return { left, top, right, bottom };
                };
                const node = document.querySelector('.mdag-node[data-id="2"]');
                const cover = attach('cover', { node: 2 });
                const label = attach('label', { node: 2 });
                const top = attach('top', { node: 2 });
                const right = attach('right', { node: 5 });
                const frame = attach('cover', { group: 'team' });
                (node?.querySelector('.mdag-note-mark') as HTMLElement).click();
                await new Promise((done) => requestAnimationFrame(done));
                return {
                    box: of(node?.querySelector('.mdag-box')),
                    content: of(node?.querySelector('.mdag-content')),
                    last: of(document.querySelector('.mdag-node[data-id="5"] .mdag-box')),
                    outline: of(document.querySelector('.mdag-frame')),
                    cover: of(cover),
                    label: of(label),
                    top: of(top),
                    right: of(right),
                    frame: of(frame),
                    popover: of(document.querySelector('.mdag-popover')),
                };
            });
            const { scale } = parent;
            const near = (actual: number, expected: number, what: string): void => expect(Math.abs(actual - expected), what).toBeLessThanOrEqual(0.5);
            for (const [placed, subject, what] of [
                [result.cover, result.box, 'cover'],
                [result.label, result.content, 'label'],
                [result.frame, result.outline, '枠の cover'],
            ] as const) {
                for (const side of ['left', 'top', 'right', 'bottom'] as const) near(placed[side], subject[side], `${what} の ${side}`);
            }
            near(result.top.bottom, result.box.top - 10 * scale, 'top の下の辺');
            near((result.top.left + result.top.right) / 2, (result.box.left + result.box.right) / 2, 'top の中央');
            near(result.right.left, result.last.right + 10 * scale, 'right の左の辺');
            // 吹き出しは名前のすぐ下 (倍率 1.25 の図では 1.25 倍)
            near(result.popover.top, result.content.bottom + 2 * 1.25 * scale, '吹き出しの上の辺');
            near(result.popover.left, result.content.left - 7 * 1.25 * scale, '吹き出しの左の辺');
        });

        test('長い詳細の一致へ移ると、吹き出しの中がスクロールして一致の文字が見える @scaled-parent', async ({ page }) => {
            const lines = Array.from({ length: 80 }, (_, line) => `    > 詳細の ${line} 行目${line === 60 ? ' 目印' : ''}  `).join('\n');
            await draw(page, `---\nmarkdag: {}\n---\n# 計画\n- 甲\n${lines}\n- 乙\n`, parent);
            await page.locator('.mdag-viewport').hover();
            await page.keyboard.press('ControlOrMeta+f');
            await page.keyboard.type('目印');
            const place = await page.evaluate(() => {
                const popover = document.querySelector('.mdag-popover') as HTMLElement;
                const walker = document.createTreeWalker(popover, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) if (walker.currentNode.textContent?.includes('目印')) break;
                const range = document.createRange();
                range.selectNodeContents(walker.currentNode);
                const [text, frame, area] = [range, popover, document.querySelector('.mdag-viewport') as Element].map((item) => item.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
                return { tall: popover.hasAttribute('data-search-tall'), middle: (text.top + text.bottom) / 2 - (frame.top + frame.bottom) / 2, height: frame.height, inside: frame.bottom <= area.bottom + 0.1 };
            });
            expect(place.tall).toBe(true);
            expect(place.inside).toBe(true);
            // 一致の文字は吹き出しの縦の真ん中あたりに来る
            expect(Math.abs(place.middle)).toBeLessThan(place.height * 0.1);
        });
    });
}

test('図の大きさと親の倍率が打ち消し合って、画面の大きさが変わらなくても、重ね置きと吹き出しが相手の位置に出る @scaled-parent', async ({ page }) => {
    await draw(page, FEATURES, PLAIN, {}, { width: 500, height: 300 });
    const far = await page.evaluate(async () => {
        const { view } = (window as unknown as ScaledWindow).diagram;
        const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done));
        view.setTransform({ x: 60, y: 80, k: 1 });
        const cover = document.createElement('div');
        view.attachOverlay(cover, { target: { node: 2 }, place: 'cover' });
        (document.querySelector('.mdag-node[data-id="2"] .mdag-note-mark') as HTMLElement).click();
        const host = document.querySelector('#figure') as HTMLElement;
        Object.assign(host.style, { width: '1000px', height: '600px' });
        Object.assign((host.parentElement as HTMLElement).style, { transform: 'scale(.5)', transformOrigin: '0 0' });
        await frame();
        await frame();
        const gaps = (): number[] => {
            const [box, content, placed, popover] = ['.mdag-node[data-id="2"] .mdag-box', '.mdag-node[data-id="2"] .mdag-content', null, '.mdag-popover'].map((selector) =>
                (selector === null ? cover : (document.querySelector(selector) as Element)).getBoundingClientRect(),
            ) as [DOMRect, DOMRect, DOMRect, DOMRect];
            return [placed.left - box.left, placed.top - box.top, placed.right - box.right, placed.bottom - box.bottom, popover.top - content.bottom - 1, popover.left - content.left + 3.5];
        };
        const resized = gaps().slice(0, 4);
        view.panBy(30, 20);
        return [...resized, ...gaps()].filter((gap) => Math.abs(gap) > 0.5);
    });
    expect(far).toEqual([]);
});

for (const parent of [PLAIN, PARENTS[0], PARENTS[1]]) {
    test(`${parent.name}: 親の倍率を変えずに図の高さだけを縮めても、開いている吹き出しは動かない @scaled-parent`, async ({ page }) => {
        await draw(page, FEATURES, parent);
        const { before, after, flipped } = await page.evaluate(async () => {
            const { view } = (window as unknown as ScaledWindow).diagram;
            const popover = document.querySelector('.mdag-popover') as HTMLElement;
            const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done));
            view.setTransform({ x: 60, y: 160, k: 1 });
            (document.querySelector('.mdag-node[data-id="2"] .mdag-note-mark') as HTMLElement).click();
            await frame();
            const before = popover.style.transform;
            // 吹き出しの下の辺が、図の領域からはみ出す高さにする
            (document.querySelector('#figure') as HTMLElement).style.height = `${view.nodeRects([2]).get(2)!.y + 40}px`;
            await frame();
            await frame();
            const after = popover.style.transform;
            // 置き直せば上に出る高さであること
            view.panBy(0, 0.001);
            return { before, after, flipped: popover.style.transform };
        });
        expect(after).toBe(before);
        expect(flipped).not.toBe(before);
    });
}

test('重ね置きも開いている吹き出しもない図では、大きさが変わっても親の倍率を測らない @scaled-parent', async ({ page }) => {
    await draw(page, FEATURES, PLAIN);
    const counts = await page.evaluate(async () => {
        const { view } = (window as unknown as ScaledWindow).diagram;
        const host = document.querySelector('#figure') as HTMLElement;
        const read = window.getComputedStyle.bind(window);
        let measured = 0;
        window.getComputedStyle = (element, pseudo) => {
            if (element.matches('.mdag-viewport')) measured += 1;
            return read(element, pseudo);
        };
        const resize = async (height: number): Promise<number> => {
            measured = 0;
            host.style.height = `${height}px`;
            for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
            return measured;
        };
        const mark = document.querySelector('.mdag-node[data-id="2"] .mdag-note-mark') as HTMLElement;
        const plain = await resize(500);
        mark.click();
        const popover = await resize(520);
        mark.click();
        const closed = await resize(540);
        const detach = view.attachOverlay(document.createElement('div'), { target: { node: 2 }, place: 'cover' });
        const overlay = await resize(560);
        detach();
        const detached = await resize(580);
        window.getComputedStyle = read;
        return { plain, popover: popover > 0, closed, overlay: overlay > 0, detached };
    });
    expect(counts).toEqual({ plain: 0, popover: true, closed: 0, overlay: true, detached: 0 });
});

// 図の画面の大きさはどちらも 500x300
const HALF = { name: '0.5 倍の 1000x600', style: { transform: 'scale(.5)', transformOrigin: '0 0' }, size: { width: 1000, height: 600 } } as const;
const SAME = { name: '等倍の 500x300', style: { transform: 'none' }, size: { width: 500, height: 300 } } as const;

// 図の大きさと親の倍率を shown のものに替える関数を、ページに置く (呼ぶ時期はテストが決める)
const prepareSwap = (page: Page, { style, size }: typeof HALF | typeof SAME): Promise<void> =>
    page.evaluate(
        ({ style, size }) => {
            (window as unknown as ScaledWindow).swap = () => {
                const host = document.querySelector('#figure') as HTMLElement;
                Object.assign(host.style, { width: `${size.width}px`, height: `${size.height}px` });
                Object.assign((host.parentElement as HTMLElement).style, style);
            };
        },
        { style, size },
    );

for (const [from, to] of [
    [HALF, SAME],
    [SAME, HALF],
] as const) {
    const scale = to === HALF ? 0.5 : 1;

    test(`${from.name} から ${to.name} に替えた、その同じ処理の中で最初に動かした検索が、替えたあとの倍率で移る @scaled-parent`, async ({ page }) => {
        // 根のすぐ右に並ぶ一致。同じ縦の並びで、500x300 の図では先のものが下にはみ出し、1000x600 の図では全部が入る
        const markdown = ['# 図', ...Array.from({ length: 12 }, (_, item) => `- 印 ${item}`)].join('\n');
        const openAt = async (shown: typeof HALF | typeof SAME): Promise<void> => {
            await draw(page, markdown, shown, {}, shown.size);
            await page.evaluate(() => (window as unknown as ScaledWindow).diagram.view.setTransform({ x: 20, y: 300, k: 1 }));
            await page.locator('.mdag-viewport').hover();
            await page.keyboard.press('ControlOrMeta+f');
            await page.keyboard.type('印');
            await expect(page.locator('.mdag-search-count')).toContainText('/ 12');
        };
        const run = (swaps: boolean) =>
            page.evaluate(
                ({ swaps, scale }) => {
                    const { swap, diagram } = window as unknown as ScaledWindow;
                    const { view } = diagram;
                    const list = document.querySelector('.mdag-search-list') as HTMLElement;
                    const input = document.querySelector('.mdag-search-input') as HTMLInputElement;
                    // 重ね置きがあれば、この移動で前の倍率を覚える
                    const cover = document.createElement('div');
                    view.attachOverlay(cover, { target: { node: 6 }, place: 'cover' });
                    view.setTransform({ x: 20, y: 40, k: 1 });
                    if (swaps) swap();
                    const steps: Array<{ inside: boolean; x: number; y: number; listHeight: string }> = [];
                    for (let step = 0; step < 12; step += 1) {
                        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                        const current = document.querySelector('.mdag-node[data-search-current] .mdag-box') as Element;
                        const [area, rect] = [document.querySelector('.mdag-viewport') as Element, current].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect];
                        const { x, y } = view.getTransform();
                        const slack = 0.1 * scale;
                        steps.push({ inside: rect.top >= area.top - slack && rect.bottom <= area.bottom + slack && rect.left >= area.left - slack, x: Math.round(x), y: Math.round(y), listHeight: list.style.maxHeight });
                    }
                    return steps;
                },
                { swaps, scale },
            );
        await openAt(to);
        const wanted = await run(false);
        await page.keyboard.press('Escape');
        await openAt(from);
        await prepareSwap(page, to);
        const got = await run(true);
        expect(wanted.every(({ inside }) => inside)).toBe(true);
        expect(got).toEqual(wanted);
    });

    test(`${from.name} から ${to.name} に替えた、その同じ処理の中で付けた重ね置きが、替えたあとの倍率で置かれる @scaled-parent`, async ({ page }) => {
        await draw(page, FEATURES, from, {}, from.size);
        await prepareSwap(page, to);
        const far = await page.evaluate(() => {
            const { swap, diagram } = window as unknown as ScaledWindow;
            const { view } = diagram;
            const attach = (): HTMLElement => {
                const cover = document.createElement('div');
                view.attachOverlay(cover, { target: { node: 2 }, place: 'cover' });
                return cover;
            };
            attach();
            view.setTransform({ x: 60, y: 80, k: 1 });
            swap();
            const [placed, box] = [attach(), document.querySelector('.mdag-node[data-id="2"] .mdag-box') as Element].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect];
            return [placed.left - box.left, placed.top - box.top, placed.right - box.right, placed.bottom - box.bottom].filter((gap) => Math.abs(gap) > 0.5);
        });
        expect(far).toEqual([]);
    });

    test(`${from.name} から ${to.name} に替えた、その同じ処理の中でパンすると、付いている重ね置きと開いている吹き出しが、次に描くこまで相手にそろう @scaled-parent`, async ({ page }) => {
        await draw(page, FEATURES, from, {}, from.size);
        await prepareSwap(page, to);
        const { gaps, moved } = await page.evaluate(
            async (scale) => {
                const { swap, diagram } = window as unknown as ScaledWindow;
                const { view } = diagram;
                const cover = document.createElement('div');
                view.attachOverlay(cover, { target: { node: 2 }, place: 'cover' });
                (document.querySelector('.mdag-node[data-id="2"] .mdag-note-mark') as HTMLElement).click();
                view.setTransform({ x: 60, y: 80, k: 1 });
                swap();
                view.panBy(10, 0);
                // 図の覚えた倍率だけが先に新しくなっても、吹き出しはまだ前の倍率の位置にある
                view.clientSpace();
                // こまを描き終えたあとに届く知らせの中で測る
                await new Promise<void>((done) => {
                    const channel = new MessageChannel();
                    channel.port1.onmessage = () => done();
                    requestAnimationFrame(() => channel.port2.postMessage(null));
                });
                const [box, content, popover, placed] = [document.querySelector('.mdag-node[data-id="2"] .mdag-box'), document.querySelector('.mdag-node[data-id="2"] .mdag-content'), document.querySelector('.mdag-popover'), cover].map((element) =>
                    (element as Element).getBoundingClientRect(),
                ) as [DOMRect, DOMRect, DOMRect, DOMRect];
                return {
                    gaps: {
                        overlay: [placed.left - box.left, placed.top - box.top, placed.right - box.right, placed.bottom - box.bottom].map(Math.abs),
                        // 吹き出しは、文字の左端から 7px 左、下の辺から 2px 下 (図の要素の中の px)
                        popover: [popover.left - (content.left - 7 * scale), popover.top - (content.bottom + 2 * scale)].map(Math.abs),
                    },
                    moved: view.getTransform(),
                };
            },
            scale,
        );
        expect(moved).toEqual({ x: 70, y: 80, k: 1 });
        expect({ overlay: Math.max(...gaps.overlay) <= 0.5, popover: Math.max(...gaps.popover) <= 0.5 }, JSON.stringify(gaps)).toEqual({ overlay: true, popover: true });
    });
}

test.describe('縮めない図 @scaled-parent', () => {
    // 図の要素の位置と大きさに端数があるときも、画面の矩形から領域の左上を引いただけの値と 1 ビットも違わない
    test('nodeRects、重ね置きの transform、ensureVisible の移る量は、引き算だけの計算と同じ値 @scaled-parent', async ({ page }) => {
        await draw(page, FEATURES, { style: { margin: '7.3px 0 0 11.7px' } }, {}, { width: 700.3, height: 300.7 });
        const result = await page.evaluate(() => {
            const { view } = (window as unknown as ScaledWindow).diagram;
            view.setTransform({ x: 33.3, y: 44.4, k: 1.1 });
            const areaOf = (): DOMRect => document.querySelector('.mdag-viewport')?.getBoundingClientRect() as DOMRect;
            const boxOf = (id: number): DOMRect => document.querySelector(`.mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect() as DOMRect;
            const expected = [1, 2, 3, 4, 5].map((id) => {
                const [area, box] = [areaOf(), boxOf(id)];
                return [id, { x: box.left - area.left, y: box.top - area.top, width: box.width, height: box.height }];
            });
            const rects = [...view.nodeRects()];
            const cover = document.createElement('div');
            view.attachOverlay(cover, { target: { node: 2 }, place: 'cover' satisfies OverlayPlacement });
            const probe = document.createElement('div');
            const [area, box] = [areaOf(), boxOf(2)];
            probe.style.transform = `translate(${box.left - area.left}px, ${box.top - area.top}px)`;
            const overlay = [cover.style.transform, probe.style.transform];

            view.setTransform({ x: -900.3, y: 44.4, k: 1.1 });
            const before = view.getTransform();
            const start = boxOf(5).left - areaOf().left;
            view.ensureVisible(5);
            const moved = view.getTransform().x - before.x;
            return { expected, rects, overlay, moved, wanted: 24 - start };
        });
        expect(result.rects).toEqual(result.expected);
        expect(result.overlay[0]).toBe(result.overlay[1]);
        expect(result.moved).toBeCloseTo(result.wanted, 6);
    });
});
