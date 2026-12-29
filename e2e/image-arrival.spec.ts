// 画像がばらばらに届くときの配置のやり直し。
// - 続けて届く間は、静かになる (150 ms) か上限 (500 ms) までまとめて 1 回で配置する。もう届く画像がなければ待たない
// - 画像によらない大きさの変化 (文字の大きさ、フォント、開閉) は待たせない
// - 待っている間の操作 (fit、focusNode、ensureVisible、検索) は、配置を済ませてから行う
// 時刻は、ページの時計 (requestAnimationFrame、setTimeout、performance.now) を差し替えて 1 こま 16 ms ずつ進めて確かめるので、
// 機械の混み具合で変わらない。大きさの変化の知らせ (ResizeObserver) と画像の読み込みは、本物のこまで届くのを待つ
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/index';
import type { Harness } from './harness';

const FRAME = 16;
const QUIET = 150;
const LIMIT = 500;
// 届くたびに配置していたとき (0.16.1) に、同じ図で箱が重なっていた時間 (3 つのブラウザで同じ)
const OVERLAP_BEFORE = { sixty: 1024, sparse: 256 };
// 配置の動きの長さ
const DURATION = 350;

interface ArrivalWindow extends Window {
    harness: Harness;
    diagram: MarkdagDiagram;
    // 配置した時刻
    layouts: number[];
    transforms: number;
    // 開閉を知らせた回数
    folds: number;
    // 開閉を知らせる受け口の中で行うこと
    onFold: (() => void) | null;
    // 配置を知らせる受け口の中で行うこと
    onLayout: (() => void) | null;
    // こまごとの、描き終えたあとの箱の重なり
    painted: Array<{ at: number; overlaps: boolean }>;
    clock: { now: () => number; frames: () => number; timers: () => number; tick: () => void };
    realFrames: (count: number) => Promise<void>;
    advance: (count: number, watch?: boolean) => Promise<void>;
    overlapping: () => boolean;
}

// 画像の名前は「名前-幅x高さ」
const image = (name: string, width: number, height: number): string => `![](/arrival/${name}-${width}x${height}.svg)`;

class Images {
    private readonly waiting = new Map<string, Route[]>();
    private readonly released = new Set<string>();

    constructor(private readonly page: Page) {}

    async listen(): Promise<void> {
        await this.page.route('**/arrival/*.svg', async (route) => {
            const name = this.nameOf(route);
            if (this.released.has(name)) return this.fulfill(route);
            this.waiting.set(name, [...(this.waiting.get(name) ?? []), route]);
        });
    }

    // 画像を届け、大きさの変化の知らせが図に届くまで待つ (時計は進めない)
    async arrive(...names: string[]): Promise<void> {
        // 一度届けた画像は、描き直したときにブラウザが取りに来ないことがある
        for (const name of names) if (!this.released.has(name)) await expect.poll(() => this.waiting.has(name)).toBe(true);
        for (const name of names) {
            this.released.add(name);
            const routes = this.waiting.get(name) ?? [];
            this.waiting.delete(name);
            await Promise.all(routes.map((route) => this.fulfill(route)));
        }
        await this.page.evaluate(async (names) => {
            const { realFrames } = window as unknown as ArrivalWindow;
            const pending = (): boolean => names.some((name) => [...document.querySelectorAll<HTMLImageElement>(`img[src*="/arrival/${name}-"]`)].some((image) => !image.complete || image.naturalWidth === 0));
            while (pending()) await realFrames(1);
            await realFrames(2);
        }, names);
    }

    private nameOf(route: Route): string {
        return /\/arrival\/(.+)-\d+x\d+\.svg$/.exec(route.request().url())?.[1] ?? '';
    }

    private fulfill(route: Route): Promise<void> {
        const [, width, height] = /-(\d+)x(\d+)\.svg$/.exec(route.request().url()) ?? [];
        return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#48c"/></svg>` });
    }
}

let images: Images;
let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    images = new Images(page);
    await images.listen();
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    await page.evaluate((frame) => {
        const target = window as unknown as ArrivalWindow;
        const realFrame = requestAnimationFrame.bind(window);
        let now = 1000;
        let serial = 1;
        let frames = new Map<number, FrameRequestCallback>();
        const timers = new Map<number, { at: number; run: () => void }>();
        performance.now = () => now;
        window.requestAnimationFrame = (callback) => (frames.set(serial, callback), serial++);
        window.cancelAnimationFrame = (id) => void frames.delete(id);
        window.setTimeout = ((callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => (timers.set(serial, { at: now + delay, run: () => callback(...args) }), serial++)) as typeof window.setTimeout;
        window.clearTimeout = (id) => void timers.delete(Number(id));
        target.realFrames = async (count) => {
            for (let index = 0; index < count; index += 1) await new Promise((done) => realFrame(done));
        };
        target.clock = {
            now: () => now,
            frames: () => frames.size,
            timers: () => timers.size,
            tick: () => {
                const until = now + frame;
                for (;;) {
                    const [due] = [...timers].filter(([, { at }]) => at <= until).sort(([, a], [, b]) => a.at - b.at);
                    if (!due) break;
                    timers.delete(due[0]);
                    now = Math.max(now, due[1].at);
                    due[1].run();
                }
                now = until;
                const callbacks = frames;
                frames = new Map();
                for (const callback of callbacks.values()) callback(now);
            },
        };
        target.overlapping = () => {
            const boxes = [...document.querySelectorAll('#a .mdag-box')].map((box) => box.getBoundingClientRect()).filter(({ width }) => width > 0).sort((a, b) => a.top - b.top);
            return boxes.some((box, index) => {
                for (let next = index + 1; next < boxes.length; next += 1) {
                    const other = boxes[next] as DOMRect;
                    if (other.top >= box.bottom - 0.5) return false;
                    if (other.left < box.right - 0.5 && box.left < other.right - 0.5) return true;
                }
                return false;
            });
        };
        target.painted = [];
        target.advance = async (count, watch = false) => {
            for (let index = 0; index < count; index += 1) {
                target.clock.tick();
                if (watch) target.painted.push({ at: now, overlaps: target.overlapping() });
                await target.realFrames(2);
            }
        };
    }, FRAME);
});

test.afterEach(() => expect(errors).toEqual([]));

async function draw(page: Page, markdown: string, options: RenderOptions = {}): Promise<void> {
    await page.evaluate(
        async ({ markdown, options }) => {
            const target = window as unknown as ArrivalWindow;
            target.layouts = [];
            target.transforms = 0;
            target.onLayout = null;
            target.folds = 0;
            target.onFold = null;
            target.diagram = target.harness.markdag.render(document.querySelector('#a') as HTMLElement, markdown, {
                ...options,
                onLayout: () => {
                    target.layouts.push(target.clock.now());
                    target.onLayout?.();
                },
                onTransform: () => void (target.transforms += 1),
                onFoldChange: () => {
                    target.folds += 1;
                    target.onFold?.();
                },
            });
            // 初めの大きさの確かめを済ませる
            await target.realFrames(2);
            await target.advance(3);
            target.layouts.length = 0;
        },
        { markdown, options },
    );
}

const advance = (page: Page, count: number, watch = false): Promise<void> => page.evaluate(({ count, watch }) => (window as unknown as ArrivalWindow).advance(count, watch), { count, watch });
const pass = (page: Page, ms: number, watch = false): Promise<void> => advance(page, Math.ceil(ms / FRAME), watch);
const now = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as ArrivalWindow).clock.now());
const layouts = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as ArrivalWindow).layouts);
const pendingWork = (page: Page): Promise<{ frames: number; transforms: number }> =>
    page.evaluate(() => {
        const { clock, transforms } = window as unknown as ArrivalWindow;
        return { frames: clock.frames(), transforms };
    });
const timers = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as ArrivalWindow).clock.timers());
const run = (page: Page, act: (target: ArrivalWindow) => void): Promise<void> => page.evaluate(`(${act.toString()})(window)`);

// 図の要素を触って、大きさの変化の知らせが届くまで待つ
async function change(page: Page, act: () => void): Promise<void> {
    await page.evaluate(act);
    await page.evaluate(() => (window as unknown as ArrivalWindow).realFrames(2));
}

// 重なっているこまの続きごとの長さ
async function overlapRuns(page: Page): Promise<number[]> {
    const painted = await page.evaluate(() => (window as unknown as ArrivalWindow).painted);
    const runs: number[] = [];
    let before = false;
    for (const { overlaps } of painted) {
        if (overlaps && !before) runs.push(0);
        if (overlaps) runs[runs.length - 1] = (runs.at(-1) ?? 0) + FRAME;
        before = overlaps;
    }
    return runs;
}

// 図の領域の左上からの、ノードの箱の今の矩形 (名前ごと)
const rectsByName = (page: Page): Promise<Record<string, { x: number; y: number; width: number; height: number }>> =>
    page.evaluate(() => {
        const { diagram } = window as unknown as ArrivalWindow;
        const names = new Map((diagram.view.getDocument()?.parsed.nodes ?? []).map((node) => [node.id, node.refText]));
        return Object.fromEntries([...diagram.view.nodeRects()].map(([id, rect]) => [names.get(id) ?? '', rect]));
    });

// 2 枚のうち late は届かないまま残る。甲 (id 2) と乙 (id 3) が隣り合う
const TWO = `# 計画\n- 甲 ${image('a', 120, 90)}\n- 乙\n- 丙 ${image('late', 80, 60)}\n- 丁\n    - 戊\n        > 詳細の文\n`;

test.describe('まとめて配置する @image-arrival', () => {
    test('画像 60 枚が 30〜790 ms にばらばらに届いても、配置し直すのは 3 回以下で、終わると重なりがなく、読み終えてから描いた図と同じ配置になる @image-arrival', async ({ page }) => {
        test.setTimeout(60_000);
        const names = Array.from({ length: 60 }, (_, index) => `m${index}`);
        const arrivals = names.map((name, index) => ({ name, at: 30 + ((index * 37) % 60) * (760 / 59) }));
        const lines = ['# 図'];
        for (let section = 0; section < 10; section += 1) {
            lines.push(`## 章 ${section}`);
            for (let item = 0; item < 14; item += 1) {
                const index = section * 6 + item / 2;
                const has = item % 2 === 0 && item < 12;
                lines.push(`- 項目 ${section}-${item}${has ? ` ${image(names[index] ?? '', 90 + ((index * 13) % 70), 50 + ((index * 17) % 60))}` : ''}`);
            }
        }
        const source = lines.join('\n');
        await draw(page, source);
        const start = await now(page);
        const left = new Set(arrivals);
        while (left.size > 0) {
            await advance(page, 1, true);
            const time = (await now(page)) - start;
            const due = [...left].filter(({ at }) => at <= time);
            for (const arrival of due) left.delete(arrival);
            if (due.length > 0) await images.arrive(...due.map(({ name }) => name));
        }
        await pass(page, LIMIT + DURATION + 100, true);
        expect((await layouts(page)).length).toBeGreaterThan(0);
        expect((await layouts(page)).length).toBeLessThanOrEqual(3);

        const total = (await overlapRuns(page)).reduce((sum, length) => sum + length, 0);
        expect(total).toBeLessThanOrEqual(OVERLAP_BEFORE.sixty);
        expect(await page.evaluate(() => (window as unknown as ArrivalWindow).overlapping())).toBe(false);

        const settled = await rectsByName(page);
        // 比べる相手は、最初の配置のときに全部の画像の大きさが分かっている図の、その 1 回の配置。
        // 読み終えた画像でも、作り直した要素では次のこままで大きさが 0 のブラウザがあるので、大きさを見た目の指定で先に決める
        const counts = await page.evaluate(async () => {
            const target = window as unknown as ArrivalWindow;
            const at = target.diagram.view.getTransform();
            const { source } = target.diagram;
            const sizes = new Map([...document.querySelectorAll<HTMLImageElement>('#a img')].map((image) => [image.getAttribute('src'), `${image.naturalWidth}x${image.naturalHeight}`]));
            const style = document.createElement('style');
            style.textContent = [...sizes].map(([src, size]) => `#a img[src="${src}"] { width: ${size.split('x')[0]}px; height: ${size.split('x')[1]}px; }`).join('\n');
            document.head.append(style);
            target.diagram.destroy();
            const counts: number[] = [];
            target.diagram = target.harness.markdag.render(document.querySelector('#a') as HTMLElement, source, {
                animate: false,
                onLayout: () => counts.push([...document.querySelectorAll<HTMLImageElement>('#a img')].filter((image) => `${image.offsetWidth}x${image.offsetHeight}` === sizes.get(image.getAttribute('src'))).length),
            });
            target.diagram.view.setTransform(at);
            await target.advance(5);
            return counts;
        });
        expect(counts).toEqual([60]);
        expect(await rectsByName(page)).toEqual(settled);
    });

    test('画像 3 枚が 700 ms おきに届く図で、1 枚ごとの重なっている時間は、待つ 150 ms と 2 こまより延びない @image-arrival', async ({ page }) => {
        await draw(page, `# 図\n${['a', 'b', 'c'].map((name, index) => `- 前 ${index}\n- 画像 ${index} ${image(name, 120, 90)}\n- 後 ${index}\n`).join('')}`);
        for (const name of ['a', 'b', 'c']) {
            await images.arrive(name);
            await pass(page, 700, true);
        }
        const runs = await overlapRuns(page);
        expect(runs).toHaveLength(3);
        for (const length of runs) expect(length).toBeLessThanOrEqual(OVERLAP_BEFORE.sparse + QUIET + 2 * FRAME);
        expect(await layouts(page)).toHaveLength(3);
    });

    test('届かない画像が残っていても、届いた画像は静かになってから 150 ms で配置する @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await images.arrive('a');
        await advance(page, 1);
        const seen = await now(page);
        expect(await layouts(page)).toEqual([]);
        await pass(page, 1000);
        const [at, ...rest] = await layouts(page);
        expect(rest).toEqual([]);
        expect((at ?? 0) - seen).toBeGreaterThanOrEqual(QUIET);
        expect((at ?? 0) - seen).toBeLessThanOrEqual(QUIET + FRAME);
    });

    test('100 ms おきに届き続けても、待ち始めから 500 ms で 1 回配置する @image-arrival', async ({ page }) => {
        const names = Array.from({ length: 9 }, (_, index) => `s${index}`);
        await draw(page, `# 図\n${names.map((name) => `- ${name} ${image(name, 90, 60)}\n`).join('')}- 残り ${image('late', 80, 60)}\n`);
        let seen = 0;
        for (const name of names) {
            await images.arrive(name);
            await advance(page, 1);
            if (seen === 0) seen = await now(page);
            await advance(page, 5);
        }
        const [at] = await layouts(page);
        expect((at ?? 0) - seen).toBeGreaterThan(QUIET + FRAME);
        expect((at ?? 0) - seen).toBeLessThanOrEqual(LIMIT + FRAME);
    });

    test('画像が 1 枚だけの図は、待たずに次のこまで配置する @image-arrival', async ({ page }) => {
        await draw(page, `# 図\n- 甲 ${image('a', 120, 90)}\n- 乙\n`);
        await images.arrive('a');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
    });

    test('最後の画像が届いたら、待ちの途中でも次のこまで配置する @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await images.arrive('a');
        await advance(page, 2);
        expect(await layouts(page)).toEqual([]);
        await images.arrive('late');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
        await pass(page, 1000);
        expect(await layouts(page)).toHaveLength(1);
    });

    test('見えていない詳細の中の届かない画像は、残りの画像に数えない。見えるようにしたら数える @image-arrival', async ({ page }) => {
        const inDetails = ['late', 'lazy'].map((name) => `    > 詳細 ${name === 'lazy' ? `<img loading="lazy" src="/arrival/${name}-80x60.svg">` : image(name, 80, 60)}\n`);
        const source = `---\nmarkdag: {}\n---\n# 図\n- 甲 ${image('a', 120, 90)}\n- 乙 ${image('b', 120, 90)}\n- 丙\n${inDetails.join('')}- 丁\n    <details><summary>閉じた所</summary><img src="/arrival/closed-80x60.svg"></details>\n`;
        await draw(page, source, { details: 'hover' });
        expect(await page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('#a .mdag-node img')].map((image) => image.checkVisibility()))).toEqual([true, true, false, false, false]);
        await images.arrive('a');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([]);
        await images.arrive('b');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
        await pass(page, 1000);
        expect(await layouts(page)).toHaveLength(1);

        await draw(page, source.replaceAll('/a-', '/c-').replaceAll('/b-', '/d-'), { details: 'always' });
        await images.arrive('c');
        await images.arrive('d');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([]);
    });

    test('読めなかった画像は、残りの画像に数えない @image-arrival', async ({ page }) => {
        await page.route('**/broken.svg', (route) => route.fulfill({ status: 404, body: '' }));
        await draw(page, `# 図\n- 甲 ${image('a', 120, 90)}\n- 乙 ![](/broken.svg)\n`);
        await page.evaluate(async () => {
            const { realFrames, advance, layouts } = window as unknown as ArrivalWindow;
            while (!document.querySelector<HTMLImageElement>('img[src="/broken.svg"]')?.complete) await realFrames(1);
            await realFrames(2);
            await advance(40);
            layouts.length = 0;
        });
        await images.arrive('a');
        await advance(page, 1);
        expect(await layouts(page)).toHaveLength(1);
    });
});

test.describe('画像によらない変化は待たせない @image-arrival', () => {
    const hold = async (page: Page): Promise<void> => {
        await images.arrive('a');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([]);
    };
    const enlarge = (page: Page, id: number): Promise<void> =>
        page.evaluate(async (id) => {
            const content = document.querySelector<HTMLElement>(`#a .mdag-node[data-id="${id}"] .mdag-content`);
            if (content) content.style.fontSize = '31px';
            await (window as unknown as ArrivalWindow).realFrames(2);
        }, id);

    test('待っている間に、別のノードの文字の大きさが変わったら、次のこまで配置する @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await hold(page);
        await enlarge(page, 3);
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
        await pass(page, 1000);
        expect(await layouts(page)).toHaveLength(1);
    });

    test('画像の届いた同じノードで、次のこまに文字の大きさが変わっても待たない @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await hold(page);
        await enlarge(page, 2);
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
    });

    test('待っている間に詳細の見せ方か枝の開閉を変えると、すぐ配置し、待ちは残らない @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await hold(page);
        await run(page, (target) => target.diagram.view.setOptions({ details: 'always' }));
        expect(await layouts(page)).toEqual([await now(page)]);
        await pass(page, 1000);
        // 詳細が出て箱の大きさが変わったぶんの確かめは、待たない
        const before = (await layouts(page)).length;
        await run(page, (target) => target.diagram.view.setFolded([5]));
        expect(await layouts(page)).toHaveLength(before + 1);
    });

    test('待っている間に枝を閉じると、すぐ配置し、待ちは残らない @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await hold(page);
        await run(page, (target) => target.diagram.view.setFolded([5]));
        expect(await layouts(page)).toEqual([await now(page)]);
        await pass(page, 1000);
        expect(await layouts(page)).toHaveLength(1);
    });

    // 幅と高さの決まった画像と、大きさの決まった枠の中で画像だけが大きくなるもの。どちらも、届いても箱の大きさは変わらない
    const fixed: Array<[string, () => void]> = [
        [
            '幅と高さの決まった画像',
            () => {
                const image = document.querySelector<HTMLElement>('#a .mdag-node[data-id="2"] img');
                if (image) Object.assign(image.style, { width: '70px', height: '40px' });
            },
        ],
        [
            '大きさの決まった枠の中の画像',
            () => {
                const image = document.querySelector<HTMLElement>('#a .mdag-node[data-id="2"] img');
                const frame = document.createElement('span');
                Object.assign(frame.style, { display: 'inline-block', width: '70px', height: '40px', overflow: 'hidden' });
                image?.replaceWith(frame);
                if (image) frame.append(image);
            },
        ],
    ];
    for (const [name, fix] of fixed) {
        for (const frames of name.startsWith('幅') ? [0, 4] : [4]) {
            test(`${name}が届き、${frames === 0 ? '同じこまに' : '数こまあとに'}文字の大きさが変わっても待たない @image-arrival`, async ({ page }) => {
                await draw(page, TWO);
                await change(page, fix);
                await advance(page, 3);
                await run(page, (target) => void (target.layouts.length = 0));
                await images.arrive('a');
                if (frames > 0) await advance(page, frames);
                expect(await layouts(page)).toEqual([]);
                await enlarge(page, 2);
                await advance(page, 1);
                expect(await layouts(page)).toEqual([await now(page)]);
            });
        }
    }

    test('画像のない図では、文字の大きさの変更で次のこまに配置する @image-arrival', async ({ page }) => {
        await draw(page, '# 図\n- 甲\n- 乙\n');
        await enlarge(page, 2);
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
    });

    test('大きさが前の配置のときに戻ったら、待ちをやめて配置しない @image-arrival', async ({ page }) => {
        const size = (): Promise<string> =>
            page.evaluate(() => {
                const box = document.querySelector('#a .mdag-node[data-id="2"] .mdag-box');
                return `${box?.scrollWidth}x${box?.scrollHeight}`;
            });
        await draw(page, TWO);
        const [idle, before] = [await timers(page), await size()];
        await hold(page);
        expect(await timers(page)).toBe(idle + 1);
        expect(await size()).not.toBe(before);
        await change(page, () => {
            const image = document.querySelector<HTMLElement>('#a .mdag-node[data-id="2"] img');
            if (image) Object.assign(image.style, { width: '0', height: '0' });
        });
        expect(await size()).toBe(before);
        await advance(page, 1);
        expect(await layouts(page)).toEqual([]);
        expect(await timers(page)).toBe(idle);
        await pass(page, LIMIT + 100);
        expect(await layouts(page)).toEqual([]);
        expect(await page.evaluate(() => (window as unknown as ArrivalWindow).overlapping())).toBe(false);
    });

    for (const act of ['fit', 'focusNode', 'ensureVisible'] as const) {
        test(`大きさが前の配置のときに戻った、その同じ処理の中で ${act} を呼んでも、配置せずに待ちをやめる @image-arrival`, async ({ page }) => {
            await draw(page, TWO);
            const idle = await timers(page);
            await hold(page);
            expect(await timers(page)).toBe(idle + 1);
            const after = await page.evaluate((act) => {
                const target = window as unknown as ArrivalWindow;
                const { view } = target.diagram;
                const image = document.querySelector<HTMLElement>('#a .mdag-node[data-id="2"] img');
                if (image) Object.assign(image.style, { width: '0', height: '0' });
                if (act === 'fit') view.fit();
                else if (act === 'focusNode') view.focusNode(2, 1);
                else view.ensureVisible(2);
                return { layouts: target.layouts.length, timers: target.clock.timers() };
            }, act);
            expect(after).toEqual({ layouts: 0, timers: idle });
            await pass(page, LIMIT + 100);
            expect(await layouts(page)).toEqual([]);
        });
    }

    // 甲の画像が届いて待っている間に、甲の箱が前の配置のときの大きさに戻り、fit で待ちが消えたあと
    const THREE = `${TWO}- 庚 ${image('b', 90, 70)}\n`;
    const holdAndReturn = async (page: Page): Promise<string> => {
        await draw(page, THREE);
        await hold(page);
        return page.evaluate(() => {
            const target = window as unknown as ArrivalWindow;
            const box = document.querySelector('#a .mdag-node[data-id="2"] .mdag-box') as HTMLElement;
            const grown = `${box.scrollWidth}x${box.scrollHeight}`;
            Object.assign((box.querySelector('img') as HTMLElement).style, { width: '0', height: '0' });
            target.diagram.view.fit();
            return grown;
        });
    };

    test('大きさが戻って fit で待ちをやめたあと、次の確かめまでに別のノードの画像が届いたら、まとめて待つ @image-arrival', async ({ page }) => {
        await holdAndReturn(page);
        await images.arrive('b');
        await advance(page, 1);
        const at = await now(page);
        expect(await layouts(page)).toEqual([]);
        await pass(page, LIMIT + 100);
        const [placed, ...rest] = await layouts(page);
        expect(rest).toEqual([]);
        expect(placed).toBeGreaterThanOrEqual(at + QUIET);
        expect(placed).toBeLessThanOrEqual(at + QUIET + FRAME);
    });

    test('大きさが戻って fit で待ちをやめたあと、同じノードが文字で同じ大きさになったら、別の画像が届いていても待たない @image-arrival', async ({ page }) => {
        const grown = await holdAndReturn(page);
        await change(page, () => {
            const text = document.createElement('span');
            text.textContent = '文字';
            Object.assign(text.style, { display: 'inline-block', overflow: 'hidden', width: '120px', height: '90px' });
            document.querySelector('#a .mdag-node[data-id="2"] img')?.after(text);
        });
        expect(
            await page.evaluate(() => {
                const box = document.querySelector('#a .mdag-node[data-id="2"] .mdag-box');
                return `${box?.scrollWidth}x${box?.scrollHeight}`;
            }),
        ).toBe(grown);
        await images.arrive('b');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([await now(page)]);
    });

    // 大きさの決まった枠の中の画像は文字で、幅と高さの決まった画像は CSS の幅で、画像の届いたあとに箱を変える
    for (const [name, fix] of fixed) {
        const byText = !name.startsWith('幅');
        test(`${name}が届いてから、大きさが戻って fit で待ちをやめたあと、${byText ? '文字の大きさ' : 'CSS の幅'}が変わったら待たない @image-arrival`, async ({ page }) => {
            await draw(page, THREE);
            await change(page, fix);
            await advance(page, 3);
            const idle = await timers(page);
            await run(page, (target) => void (target.layouts.length = 0));
            await images.arrive('b');
            await advance(page, 1);
            expect(await timers(page)).toBe(idle + 1);
            // 箱の大きさは変わらず、次の確かめもまだ来ない
            await images.arrive('a');
            await page.evaluate(() => {
                Object.assign((document.querySelector('#a .mdag-node[data-id="7"] img') as HTMLElement).style, { width: '0', height: '0' });
                (window as unknown as ArrivalWindow).diagram.view.fit();
            });
            expect(await timers(page)).toBe(idle);
            // 枠の中の画像は、届くと 1 行目の高さが決まる。箱の大きさは同じでも、線の入る高さが変わるので、fit の前に 1 回だけ配置する
            expect(await layouts(page)).toEqual(byText ? [await now(page)] : []);
            await run(page, (target) => void (target.layouts.length = 0));
            if (byText) await enlarge(page, 2);
            else await change(page, () => void ((document.querySelector('#a .mdag-node[data-id="2"] img') as HTMLElement).style.width = '130px'));
            await advance(page, 1);
            expect(await layouts(page)).toEqual([await now(page)]);
        });
    }

    test('待っている間に、箱の大きさを変えない画像が届いても、150 ms を数え直さない @image-arrival', async ({ page }) => {
        await draw(page, THREE);
        await change(page, () => {
            const image = document.querySelector<HTMLElement>('#a .mdag-node[data-id="7"] img');
            if (image) Object.assign(image.style, { width: '70px', height: '40px' });
        });
        await advance(page, 3);
        await run(page, (target) => void (target.layouts.length = 0));
        await hold(page);
        const at = await now(page);
        await pass(page, 100);
        await images.arrive('b');
        await pass(page, LIMIT + 100);
        const [placed, ...rest] = await layouts(page);
        expect(rest).toEqual([]);
        expect(placed).toBeGreaterThanOrEqual(at + QUIET);
        expect(placed).toBeLessThanOrEqual(at + QUIET + FRAME);
    });

    for (const [name, source] of [
        ['画像のない図', '# 図\n- 甲\n- 乙 \uEB01\uEB01\uEB01\n'],
        ['画像を待っている図', TWO.replace('- 乙', '- 乙 \uEB01\uEB01\uEB01')],
    ] as const) {
        test(`${name}で、あとから届いたフォントで文字の幅が変わったら、次のこまで配置する @image-arrival`, async ({ page }) => {
            let send = (): void => {};
            const asked = new Promise<void>((done) => {
                void page.route('**/arrival-font.ttf', async (route) => {
                    done();
                    await new Promise<void>((ready) => (send = ready));
                    await route.fulfill({ contentType: 'font/ttf', body: readFileSync('node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.ttf') });
                });
            });
            // このフォントにだけある字を 3 倍の大きさで出し、代わりの字と必ず幅が変わるようにする
            await page.addStyleTag({
                content: '@font-face { font-family: arrival; src: url("/arrival-font.ttf"); font-display: swap; size-adjust: 300%; } .mdag-node .mdag-content { font-family: arrival, sans-serif; }',
            });
            await draw(page, source);
            await asked;
            const width = (): Promise<number> => page.evaluate(() => document.querySelector('#a .mdag-node[data-id="3"] .mdag-box')?.scrollWidth ?? 0);
            const before = await width();
            if (name === '画像を待っている図') await hold(page);
            send();
            await page.evaluate(async () => {
                const { realFrames } = window as unknown as ArrivalWindow;
                while ([...document.fonts].some(({ status }) => status !== 'loaded')) await realFrames(1);
                await realFrames(2);
            });
            expect(await width()).toBeGreaterThan(before + 30);
            await advance(page, 1);
            expect(await layouts(page)).toEqual([await now(page)]);
            await pass(page, 1000);
            expect(await layouts(page)).toHaveLength(1);
        });
    }
});

test.describe('待ちを済ませてから行う操作 @image-arrival', () => {
    // 真ん中の画像が届くと、上の一致は上へ、下の一致は下へ動く
    const HEIGHT = 400;
    const tall = (extra = '', skip = '', picture = image('a', 60, HEIGHT)): string => {
        const rows = Array.from({ length: 40 }, (_, index) => (index === 20 ? `- 画像 ${picture}\n` : skip === `決済 ${index}` ? '' : `- 決済 ${index}\n`));
        return `# 計画\n${extra}${rows.join('')}- 残り ${image('late', 40, 30)}\n`;
    };
    const drawTall = async (page: Page): Promise<void> => {
        await draw(page, tall());
        await run(page, (target) => {
            const { view } = target.diagram;
            const root = view.nodeRects([1]).get(1);
            if (root) view.panBy(40 - root.x, 300 - root.y);
        });
        await advance(page, 2);
    };
    const hold = async (page: Page): Promise<void> => {
        await images.arrive('a');
        await advance(page, 1);
        expect(await layouts(page)).toEqual([]);
    };
    const openSearch = async (page: Page): Promise<void> => {
        await page.mouse.move(700, 560);
        await page.keyboard.press('ControlOrMeta+f');
        expect(await page.locator('#a .mdag-search').count()).toBe(1);
    };
    const current = (page: Page): Promise<string | null> => page.evaluate(() => document.querySelector('#a .mdag-search-item[aria-selected="true"] .mdag-search-name')?.textContent ?? null);
    const isVisible = ({ y, height }: { y: number; height: number }): boolean => y >= 0 && y + height <= 600;
    const firstVisible = async (page: Page): Promise<string | undefined> =>
        Object.entries(await rectsByName(page))
            .filter(([name, rect]) => name.startsWith('決済') && isVisible(rect))
            .sort(([, a], [, b]) => a.y - b.y)[0]?.[0];

    for (const act of ['fit', 'focusNode', 'ensureVisible'] as const) {
        test(`待っている間の ${act} は、新しい配置で位置を決める @image-arrival`, async ({ page }) => {
            await drawTall(page);
            await hold(page);
            const at = await now(page);
            await page.evaluate((act) => {
                const { view } = (window as unknown as ArrivalWindow).diagram;
                if (act === 'fit') view.fit();
                else if (act === 'focusNode') view.focusNode(30, 1);
                else view.ensureVisible(42);
            }, act);
            expect(await layouts(page)).toEqual([at]);
            const placed = await page.evaluate(() => (window as unknown as ArrivalWindow).diagram.view.getTransform());
            await pass(page, 1000);
            expect(await layouts(page)).toHaveLength(1);
            expect(await page.evaluate(() => (window as unknown as ArrivalWindow).diagram.view.getTransform())).toEqual(placed);
            const result = await page.evaluate((act) => {
                const { view } = (window as unknown as ArrivalWindow).diagram;
                const before = view.getTransform();
                if (act === 'fit') view.fit();
                else if (act === 'focusNode') view.focusNode(30, 1);
                else view.ensureVisible(42);
                return { before, after: view.getTransform() };
            }, act);
            // firefox は要素の矩形を 1/60 px に丸めるので、すぐ隣の値になることがある
            for (const key of ['x', 'y', 'k'] as const) expect(result.after[key]).toBeCloseTo(result.before[key], 2);
        });
    }

    test('待っている間に、枝の開閉のない次の一致へ移ると、新しい配置で移り、待ちの時間が過ぎても見えている @image-arrival', async ({ page }) => {
        await drawTall(page);
        await openSearch(page);
        await page.keyboard.type('決済 3');
        await pass(page, 600);
        // 決済 3 から決済 30 へ。決済 30 は画像の下にある
        await run(page, (target) => void (target.layouts.length = 0));
        await hold(page);
        await page.keyboard.press('Enter');
        const name = await current(page);
        expect(await layouts(page)).toHaveLength(1);
        await pass(page, 1500);
        const rect = (await rectsByName(page))[name ?? ''];
        expect(rect && isVisible(rect)).toBe(true);
        expect(await layouts(page)).toHaveLength(1);
    });

    test('待っている間に検索を開いて打つと、新しい配置で見えている最初の一致が選ばれる @image-arrival', async ({ page }) => {
        await drawTall(page);
        const old = await firstVisible(page);
        await openSearch(page);
        await hold(page);
        await page.keyboard.type('決');
        const name = await current(page);
        await pass(page, 1000);
        const expected = await firstVisible(page);
        expect(expected).not.toBe(old);
        expect(name).toBe(expected);
    });

    test('覚えていた文字で検索を開き直すときも、新しい配置で見えている最初の一致が選ばれる @image-arrival', async ({ page }) => {
        await drawTall(page);
        await openSearch(page);
        await page.keyboard.type('決');
        await page.keyboard.press('Escape');
        // 前の今の一致は画面の外に置く
        await run(page, (target) => target.diagram.view.panBy(0, -60));
        const old = await firstVisible(page);
        await advance(page, 1);
        await hold(page);
        await page.keyboard.press('ControlOrMeta+f');
        const name = await current(page);
        await pass(page, 1000);
        const expected = await firstVisible(page);
        expect(expected).not.toBe(old);
        expect(name).toBe(expected);
    });

    const rowOf = (page: Page, name: string) => page.locator('#a .mdag-search-item').filter({ has: page.getByText(name, { exact: true }) });

    // 配置を知らせる受け口の中で 1 回だけ、文書を差し替える
    const replaceOnLayout = (page: Page, source: string): Promise<void> =>
        page.evaluate((source) => {
            const target = window as unknown as ArrivalWindow;
            target.onLayout = () => {
                target.onLayout = null;
                target.diagram.update(source);
            };
        }, source);

    test('配置を知らせる受け口で番号のずれる文書に差し替わっても、押した行の一致へ移る @image-arrival', async ({ page }) => {
        await drawTall(page);
        await openSearch(page);
        await page.keyboard.type('決済');
        await hold(page);
        await replaceOnLayout(page, tall('- 増えた 1\n- 増えた 2\n', '', ''));
        await rowOf(page, '決済 35').click();
        expect(await current(page)).toBe('決済 35');
        await pass(page, 1000);
        const rect = (await rectsByName(page))['決済 35'];
        expect(rect && isVisible(rect)).toBe(true);
    });

    test('配置を知らせる受け口で押した行の一致がなくなったら、移らない @image-arrival', async ({ page }) => {
        await drawTall(page);
        await openSearch(page);
        await page.keyboard.type('決済');
        const before = await current(page);
        await hold(page);
        await replaceOnLayout(page, tall('- 増えた 1\n', '決済 35'));
        await rowOf(page, '決済 35').click();
        expect(await current(page)).toBe(before);
    });

    const entries: Array<[string, (page: Page) => Promise<void>, boolean]> = [
        ['fit', (page) => run(page, (target) => target.diagram.view.fit()), false],
        ['focusNode', (page) => run(page, (target) => target.diagram.view.focusNode(30, 1)), false],
        ['ensureVisible', (page) => run(page, (target) => target.diagram.view.ensureVisible(42)), false],
        ['検索を開く', (page) => page.keyboard.press('ControlOrMeta+f'), false],
        ['検索の文字を打つ', (page) => page.keyboard.press('3'), true],
        ['次の一致へ移る', (page) => page.keyboard.press('Enter'), true],
        ['検索の行を押す', (page) => rowOf(page, '決済 35').click(), true],
        ['検索のチェックボックスを押す', (page) => page.locator('#a .mdag-search-options input').first().click(), true],
    ];
    for (const [name, act, opened] of entries) {
        const prepare = async (page: Page): Promise<void> => {
            await drawTall(page);
            if (opened) {
                await openSearch(page);
                await page.keyboard.type('決済 ');
                await pass(page, 600);
            } else await page.mouse.move(700, 560);
            await run(page, (target) => void (target.layouts.length = 0));
            await hold(page);
        };

        test(`${name}: 済ませる途中の受け口で図を片付けても、描画の予約も表示位置の知らせも残らない @image-arrival`, async ({ page }) => {
            await prepare(page);
            await run(page, (target) => {
                target.onLayout = () => {
                    target.onLayout = null;
                    target.diagram.destroy();
                    target.transforms = 0;
                };
            });
            await act(page);
            expect(await layouts(page)).toHaveLength(1);
            expect(await pendingWork(page)).toEqual({ frames: 0, transforms: 0 });
            await pass(page, 600);
            expect(await layouts(page)).toHaveLength(1);
            expect(await pendingWork(page)).toEqual({ frames: 0, transforms: 0 });
        });

        test(`${name}: 済ませる途中の受け口で文書を差し替えても、誤りが出ず、図が新しい文書になる @image-arrival`, async ({ page }) => {
            await prepare(page);
            await replaceOnLayout(page, tall('- 増えた 1\n'));
            await act(page);
            await pass(page, 1000);
            expect(Object.keys(await rectsByName(page))).toContain('増えた 1');
            expect(await page.evaluate(() => (window as unknown as ArrivalWindow).overlapping())).toBe(false);
        });
    }

    for (const act of ['focusNode', 'ensureVisible'] as const) {
        test(`済ませる途中の受け口で文書が替わったら、${act} は表示位置を動かさない @image-arrival`, async ({ page }) => {
            await drawTall(page);
            await hold(page);
            await replaceOnLayout(page, tall('- 増えた 1\n'));
            const moved = await page.evaluate((act) => {
                const { view } = (window as unknown as ArrivalWindow).diagram;
                const before = view.getTransform();
                if (act === 'focusNode') view.focusNode(30, 1);
                else view.ensureVisible(42);
                return { before, after: view.getTransform() };
            }, act);
            expect(moved.after).toEqual(moved.before);
        });
    }

    // 戊 (6) は閉じた枝 (5) の中。待っている配置を済ませたあと、祖先を開くための 2 回目の配置がある
    for (const act of ['focusNode', 'ensureVisible'] as const) {
        for (const at of ['2 回目の配置', '開閉'] as const) {
            for (const what of ['図を片付ける', '文書を差し替える'] as const) {
                test(`閉じた枝を開く ${act}: ${at}を知らせる受け口で${what}と、残りの知らせと移動をやめる @image-arrival`, async ({ page }) => {
                    await draw(page, TWO);
                    await run(page, (target) => target.diagram.view.setFolded([5]));
                    await pass(page, 600);
                    await run(page, (target) => void (target.layouts.length = 0));
                    await hold(page);
                    const result = await page.evaluate(
                        ({ act, at, what }) => {
                            const target = window as unknown as ArrivalWindow;
                            const { diagram } = target;
                            const { view } = diagram;
                            view.setTransform({ x: -2000, y: -2000, k: 1 });
                            target.transforms = target.folds = 0;
                            let calls = 0;
                            let told = { transforms: 0, folds: 0 };
                            const cut = (): void => {
                                target.onLayout = target.onFold = null;
                                if (what === '図を片付ける') diagram.destroy();
                                else diagram.update('# 別の図\n- い\n- ろ\n- は\n- に\n- ほ\n- へ\n');
                                told = { transforms: target.transforms, folds: target.folds };
                            };
                            if (at === '開閉') target.onFold = cut;
                            else
                                target.onLayout = () => {
                                    calls += 1;
                                    if (calls === 2) cut();
                                };
                            const before = view.getTransform();
                            if (act === 'focusNode') view.focusNode(6, 1);
                            else view.ensureVisible(6);
                            return { told, after: { transforms: target.transforms, folds: target.folds }, before, now: view.getTransform(), cut: target.onLayout === null && target.onFold === null };
                        },
                        { act, at, what },
                    );
                    expect(result.cut).toBe(true);
                    expect(result.after).toEqual(result.told);
                    expect(result.told).toEqual({ transforms: 0, folds: at === '開閉' ? 1 : 0 });
                    if (what === '文書を差し替える') expect(result.now).toEqual(result.before);
                    else expect((await pendingWork(page)).frames).toBe(0);
                });
            }
        }
    }

    for (const [name, sameModel] of [
        ['文書を差し替え', false],
        ['同じ GraphModel のまま文書だけを差し替え', true],
    ] as const) {
        test(`閉じた枝を開く focusNode: 2 回目の配置を知らせる受け口で${name}、その中で枝を開くと、開く動きが続く @image-arrival`, async ({ page }) => {
            const next = '---\nmarkdag: {}\n---\n# 別の図\n- い <!-- markdag: fold -->\n    - ろ\n    - は\n    - に\n    - ほ\n    - へ\n    - と\n';
            // 差し替えて枝を開いた直後からの、こまごとの、開いた枝の最後のノードの縦の位置
            const track = async (nested: boolean): Promise<number[]> => {
                await draw(page, TWO);
                await run(page, (target) => target.diagram.view.setFolded([5]));
                await pass(page, 600);
                await run(page, (target) => void (target.layouts.length = 0));
                // 待っている配置を済ませるのが 1 回目、祖先を開くのが 2 回目
                if (nested) await hold(page);
                const calls = await page.evaluate(
                    ({ nested, next, sameModel }) => {
                        const target = window as unknown as ArrivalWindow;
                        const { diagram, harness } = target;
                        const { view } = diagram;
                        let calls = 0;
                        const replace = (): void => {
                            target.onLayout = null;
                            const shown = view.getDocument();
                            if (sameModel && shown) view.setDocument(harness.markdag.parseDocument(next), shown.model);
                            else diagram.update(next);
                            view.setTransform({ x: 20, y: 200, k: 1 });
                            view.setFolded([]);
                        };
                        if (!nested) replace();
                        else {
                            target.onLayout = () => {
                                calls += 1;
                                if (calls === 2) replace();
                            };
                            view.focusNode(6, 1);
                        }
                        return calls;
                    },
                    { nested, next, sameModel },
                );
                expect(calls).toBe(nested ? 2 : 0);
                const places: number[] = [];
                for (let frame = 0; frame < 30; frame += 1) {
                    places.push(Math.round((await rectsByName(page))['と']?.y ?? Number.NaN));
                    await advance(page, 1);
                }
                await run(page, (target) => target.diagram.destroy());
                return places;
            };
            const alone = await track(false);
            expect(new Set(alone).size).toBeGreaterThan(5);
            expect(await track(true)).toEqual(alone);
        });
    }

    test('動かして見せる配置の受け口で文書を差し替えると、元の配置の残りは新しい図を動かさない @image-arrival', async ({ page }) => {
        const next = '# 別の図\n- い\n- ろ\n';
        const framesAfter = (inside: boolean): Promise<number> =>
            page.evaluate(
                ({ inside, next }) => {
                    const target = window as unknown as ArrivalWindow;
                    const replace = (): void => {
                        target.onLayout = null;
                        target.diagram.update(next);
                    };
                    if (inside) {
                        target.onLayout = replace;
                        target.diagram.view.setFolded([5]);
                    } else replace();
                    return target.clock.frames();
                },
                { inside, next },
            );
        await draw(page, TWO);
        const alone = await framesAfter(false);
        await run(page, (target) => target.diagram.destroy());
        await draw(page, TWO);
        expect(await framesAfter(true)).toBe(alone);
        await pass(page, 600);
        expect(Object.keys(await rectsByName(page))).toEqual(['別の図', 'い', 'ろ']);
    });

    test('動かして見せる配置の受け口で枝を開閉すると、その配置の動きが 1 つだけ続き、最後の配置で止まる @image-arrival', async ({ page }) => {
        await draw(page, TWO.replace('- 乙', '- 乙\n    - 己'));
        // 内側の開閉が予約したこまを、外側の配置の残りが取り消したり、予約し直したりしない
        const after = await page.evaluate(() => {
            const target = window as unknown as ArrivalWindow;
            const { requestAnimationFrame: request, cancelAnimationFrame: cancel } = window;
            const calls = { requested: 0, cancelled: 0, started: 0 };
            target.onLayout = () => {
                target.onLayout = null;
                const before = target.clock.frames();
                target.diagram.view.setFolded([3, 6]);
                calls.started = target.clock.frames() - before;
                window.requestAnimationFrame = (callback) => ((calls.requested += 1), request(callback));
                window.cancelAnimationFrame = (id) => ((calls.cancelled += 1), cancel(id));
            };
            target.diagram.view.setFolded([6]);
            Object.assign(window, { requestAnimationFrame: request, cancelAnimationFrame: cancel });
            return calls;
        });
        expect(after).toEqual({ requested: 0, cancelled: 0, started: 1 });
        expect(await layouts(page)).toHaveLength(2);
        await pass(page, 600);
        const moved = await rectsByName(page);
        expect(Object.keys(moved)).not.toContain('己');
        await run(page, (target) => target.diagram.view.setOptions({ animate: false }));
        expect(await rectsByName(page)).toEqual(moved);
    });

    // 前の検索の入力欄と行は、閉じて開き直した検索のものではない
    const reopenOnLayout = (page: Page, source: string | null): Promise<void> =>
        page.evaluate((source) => {
            const target = window as unknown as ArrivalWindow;
            target.onLayout = () => {
                target.onLayout = null;
                const search = target.harness.markdag.attachSearch(target.diagram.view);
                search.close();
                if (source !== null) target.diagram.update(source);
                search.open();
            };
        }, source);
    const field = (page: Page): Promise<string> => page.locator('#a .mdag-search-input').inputValue();
    const count = (page: Page): Promise<string | null> => page.locator('#a .mdag-search-count').textContent();

    test('打った文字の始めの配置の途中で検索を閉じて開き直すと、打った文字は新しい検索に入らない @image-arrival', async ({ page }) => {
        await drawTall(page);
        await openSearch(page);
        await page.keyboard.type('決済 ');
        await pass(page, 600);
        const before = await count(page);
        await hold(page);
        await reopenOnLayout(page, null);
        await page.keyboard.press('3');
        await pass(page, 600);
        expect(await field(page)).toBe('決済 ');
        expect((await count(page))?.split('/')[1]).toBe(before?.split('/')[1]);
    });

    for (const [name, source] of [
        ['そのまま', null],
        ['番号のずれる文書に替えて', tall('- 増えた 1\n- 増えた 2\n', '', '')],
    ] as const) {
        test(`行を押した始めの配置の途中で検索を閉じ、${name}開き直すと、押した行へは移らない @image-arrival`, async ({ page }) => {
            await drawTall(page);
            await openSearch(page);
            await page.keyboard.type('決済');
            await pass(page, 600);
            await hold(page);
            await reopenOnLayout(page, source);
            await page.evaluate(() => {
                const target = window as unknown as ArrivalWindow;
                const search = target.harness.markdag.attachSearch(target.diagram.view);
                const open = search.open.bind(search);
                // 開き直した検索が選んだ一致を控える
                Object.assign(target, { picked: '' });
                search.open = () => {
                    open();
                    Object.assign(target, { picked: document.querySelector('#a .mdag-search-item[aria-selected="true"] .mdag-search-name')?.textContent ?? '' });
                };
            });
            await rowOf(page, '決済 35').click();
            const picked = await page.evaluate(() => (window as unknown as { picked: string }).picked);
            expect(picked).not.toBe('');
            expect(['決済 33', '決済 35']).not.toContain(picked);
            expect(await current(page)).toBe(picked);
        });
    }

    for (const way of ['タイマー', 'fit'] as const) {
        test(`配置を知らせる受け口の中で fit を呼んでも、1 回の待ちについて配置は 1 回だけ (${way}で済ませたとき) @image-arrival`, async ({ page }) => {
            await draw(page, TWO);
            await run(page, (target) => void (target.onLayout = () => target.diagram.view.fit()));
            await images.arrive('a');
            await advance(page, 1);
            expect(await layouts(page)).toEqual([]);
            if (way === 'fit') await run(page, (target) => target.diagram.view.fit());
            await pass(page, 1000);
            expect(await layouts(page)).toHaveLength(1);
        });
    }

    test('次のこまに大きさの確かめを予約したまま destroy すると、確かめない @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        await pass(page, 600);
        await images.arrive('a');
        expect((await pendingWork(page)).frames).toBeGreaterThan(0);
        await run(page, (target) => target.diagram.destroy());
        expect((await pendingWork(page)).frames).toBe(0);
        await pass(page, 1000);
        expect(await layouts(page)).toEqual([]);
    });

    test('待っている間に destroy すると、待ちのタイマーも残らない @image-arrival', async ({ page }) => {
        await draw(page, TWO);
        const idle = await timers(page);
        await hold(page);
        expect(await timers(page)).toBe(idle + 1);
        await run(page, (target) => target.diagram.destroy());
        expect(await timers(page)).toBe(idle);
        await pass(page, 1000);
        expect(await layouts(page)).toEqual([]);
    });
});
