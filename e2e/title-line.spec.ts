// 線が入る高さを、描いた字の場所と比べる: 詳細を開いたノードでも、行の高さを変えた図でも、CSS の動きのある箱でも、線は題の 1 行目の真ん中に入る。
// 字の場所はブラウザで並べないと決まらないので、偽の頁で見る vitest (view-title-line) では見ていない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build。ページはサーバーを使わず setContent で作る
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const IIFE = resolve('dist/markdag.iife.js');
// 線の高さは 0.5px の刻みに丸める。字の矩形は、書体によって行の真ん中から少しずれる
const TOL = 1.5;

const SOURCE = `---
markdag:
    details: { display: always }
    relations:
        depends:
            - $design --> $release
---
# 計画
- 設計 $design
    > 1 行目の説明
    > 2 行目の説明
    > 3 行目の説明
    - 画面
    - データ
- 実装
    > 1 行目の説明
    > 2 行目の説明
- 公開 $release
    > 1 行目の説明
`;

interface Entry {
    name: string;
    // 線の終わりの高さから、題の字の真ん中の高さを引いた値 (図の px)
    gap: number;
    // 箱の下から見た線の終わりの高さ
    fromBottom: number;
}

async function draw(page: Page, { style = '', css = '', change = '' }: { style?: string; css?: string; change?: '' | 'theme' }): Promise<Entry[]> {
    expect(existsSync(IIFE), '先に npm run build').toBe(true);
    await page.setContent(`<style>#stage { position: relative; width: 900px; height: 700px; ${style} } ${css}</style><div id="stage"></div>`);
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    return page.evaluate(
        async ({ source, change }) => {
            const { markdag } = window as unknown as { markdag: { init(): Promise<void>; render(element: HTMLElement, source: string, options: object): { view: { setOptions(options: object): void; getTransform(): { y: number; k: number } } } } };
            await markdag.init();
            const stage = document.getElementById('stage') as HTMLElement;
            const wait = (time: number) => new Promise((done) => setTimeout(done, time));
            const { view } = markdag.render(stage, source, { animate: false, ...(change === 'theme' ? { details: 'popover' } : {}) });
            await wait(100);
            if (change === 'theme') {
                view.setOptions({ theme: 'dark' });
                await wait(30);
                view.setOptions({ details: 'always' });
            }
            await wait(1300);
            const { y, k } = view.getTransform();
            const top = stage.getBoundingClientRect().top + y;
            const inDiagram = (value: number): number => (value - top) / k;
            return [...stage.querySelectorAll<SVGPathElement>('.mdag-edge')].flatMap((path) => {
                const node = stage.querySelector(`.mdag-node[data-id="${path.dataset.key?.split('>')[1]}"]`);
                const content = node?.querySelector('.mdag-content');
                const text = content && document.createTreeWalker(content, NodeFilter.SHOW_TEXT).nextNode();
                if (!node || !text || !node.querySelector('.mdag-details')) return [];
                const range = document.createRange();
                range.selectNodeContents(text);
                const [title] = range.getClientRects();
                const end = path.getPointAtLength(path.getTotalLength()).y;
                const box = node.querySelector('.mdag-box')?.getBoundingClientRect();
                return title && box ? [{ name: path.dataset.key ?? '', gap: end - inDiagram((title.top + title.bottom) / 2), fromBottom: inDiagram(box.bottom) - end }] : [];
            });
        },
        { source: SOURCE, change },
    );
}

function expectAtTitles(entries: Entry[]): void {
    expect(entries.map(({ name }) => name).sort(), '前提: 詳細を開いたノードに入る線').toEqual(['depends:2>6', 'tree:1>2', 'tree:1>5']);
    for (const { name, gap, fromBottom } of entries) {
        expect(Math.abs(gap), `${name} の高さと題の真ん中`).toBeLessThanOrEqual(TOL);
        expect(fromBottom, `${name} は箱の下ではない`).toBeGreaterThan(10);
    }
}

test.describe('線は題の 1 行目の真ん中に入る', () => {
    for (const font of ['300 16px/20px sans-serif', '400 20px/28px sans-serif', '400 26px/36px sans-serif', '400 11px/14px sans-serif', '400 24px sans-serif']) {
        test(`文字と行の高さが ${font}`, async ({ page }) => {
            expectAtTitles(await draw(page, { style: `--markdag-font: ${font};` }));
        });
    }

    test('詳細が 1 回だけ濃くなって出る', async ({ page }) => {
        expectAtTitles(await draw(page, { css: '@keyframes appear { from { opacity: 0 } to { opacity: 1 } } .mdag-details { animation: appear 0.3s }' }));
    });
    test('1 つのノードだけが点滅を続ける', async ({ page }) => {
        expectAtTitles(await draw(page, { css: '@keyframes blink { 50% { opacity: 0.4 } } .mdag-node[data-id="2"] .mdag-content { animation: blink 1s infinite }' }));
    });
    test('1 つのノードの字が上下に動き続ける: 止まっているときの場所に入る', async ({ page }) => {
        const [still, moving] = [await draw(page, {}), await draw(page, { css: '@keyframes hop { 50% { transform: translateY(-6px) } } .mdag-node[data-id="2"] .mdag-content { animation: hop 1s infinite }' })];
        expect(moving.map(({ name, fromBottom }) => [name, Math.round(fromBottom)])).toEqual(still.map(({ name, fromBottom }) => [name, Math.round(fromBottom)]));
    });
    test('テーマを切り替えて色が移っている間に詳細を開く', async ({ page }) => {
        expectAtTitles(await draw(page, { css: '.mdag-content { transition: color 1s }', change: 'theme' }));
    });

    test('大きさの決まった箱で切り取った画像は、見える所の真ん中', async ({ page }) => {
        await page.route('https://image.test/tall.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="300"><rect width="60" height="300" fill="teal"/></svg>' }));
        await page.setContent('<style>#stage { position: relative; width: 900px; height: 700px } .mdag-node[data-id="6"] .mdag-content { height: 40px; overflow: hidden }</style><div id="stage"></div>');
        await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
        const { scale, end, box, image } = await page.evaluate(async () => {
            const { markdag } = window as unknown as { markdag: { init(): Promise<void>; render(element: HTMLElement, source: string, options: object): unknown } };
            await markdag.init();
            const stage = document.getElementById('stage') as HTMLElement;
            markdag.render(stage, '---\nmarkdag:\n    relations:\n        depends:\n            - $a --> $b\n---\n# 計画\n- 甲 $a\n    - 子 1\n    - 子 2\n    - 子 3\n- ![](https://image.test/tall.svg) $b\n', { animate: false });
            await new Promise((done) => setTimeout(done, 1300));
            const path = stage.querySelector('.mdag-edge[data-key="depends:2>6"]') as SVGPathElement;
            const at = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM() as DOMMatrix);
            const heightsOf = (selector: string): { top: number; bottom: number } => {
                const { top, bottom } = (stage.querySelector(selector) as Element).getBoundingClientRect();
                return { top, bottom };
            };
            return { scale: (path.getScreenCTM() as DOMMatrix).a, end: at.y, box: heightsOf('.mdag-node[data-id="6"] .mdag-box'), image: heightsOf('.mdag-node[data-id="6"] img') };
        });
        expect(image.bottom, '前提: 画像は箱の下まで続く').toBeGreaterThan(box.bottom + 100);
        expect(Math.abs(end - (box.top + box.bottom) / 2) / scale).toBeLessThanOrEqual(TOL);
    });
});
