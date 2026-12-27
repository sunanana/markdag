// 飾りのライブラリの控えを、本物の script の読み込みを通して確かめる。何も用意していない普通のページで、
// markdag が CDN から読んだライブラリは変わっていない式とコードにもう一度は呼ばず、ページが用意したものは毎回呼ぶ。
// CDN への要求は page.route で差し替え、実際の通信はしない。
import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { Harness } from './harness';
import type { MarkdagDiagram } from '../src/index';

interface Calls {
    katex: string[];
    hljs: string[];
}
type TestWindow = Window & { harness: Harness; diagram: MarkdagDiagram; calls: Calls };

const MATH_SCRIPT = 'https://cdn.jsdelivr.net/npm/katex@0.16.18/dist/katex.min.js';
const CODE_SCRIPT = 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js';

// 本物の配布物と同じ置き方 (KaTeX は self への代入、highlight.js は最上位の var)。呼ばれた式とコードを window.calls に残す
const MATH_STUB = `(typeof self !== 'undefined' ? self : this).katex = { version: '0.16.18', renderToString: (tex) => { window.calls.katex.push(tex); return '<b class="stub-katex">' + tex + '</b>'; } };`;
const CODE_STUB = `var hljs = function () { return { versionString: '11.11.1', getLanguage: () => true, highlight: (code) => { window.calls.hljs.push(code); return { value: '<i class="stub-hljs">' + code + '</i>' }; } }; }();`;
const STUBS: Record<string, string> = { [MATH_SCRIPT]: MATH_STUB, [CODE_SCRIPT]: CODE_STUB };

const DOC = ['# Root', '', '- Math $a^2$', '- Other $b$', '- Code', '', '  ```js', '  const x = 1;', '  ```', ''].join('\n');

async function open(page: Page): Promise<void> {
    await page.route('https://cdn.jsdelivr.net/**', (route: Route) => {
        const url = route.request().url();
        if (url.endsWith('.css')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
        return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: STUBS[url] ?? '' });
    });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    const integrity = Object.fromEntries(Object.entries(STUBS).map(([url, body]) => [url, `sha384-${createHash('sha384').update(body).digest('base64')}`]));
    await page.evaluate((integrity) => {
        const target = window as unknown as TestWindow;
        target.calls = { katex: [], hljs: [] };
        for (const [url, value] of Object.entries(integrity)) target.harness.overrideScriptIntegrity(url, value);
    }, integrity);
}

async function render(page: Page, markdown: string): Promise<void> {
    await page.evaluate((markdown) => {
        const target = window as unknown as TestWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('container is missing');
        target.diagram = target.harness.markdag.render(container, markdown, { animate: false });
    }, markdown);
}

// 原文を差し替え、その間にライブラリが呼ばれた式とコードを返す
const update = (page: Page, markdown: string): Promise<Calls> =>
    page.evaluate((markdown) => {
        const target = window as unknown as TestWindow;
        target.calls = { katex: [], hljs: [] };
        target.diagram.update(markdown);
        return target.calls;
    }, markdown);

test.describe('飾りのライブラリの控え', () => {
    test('markdag が CDN から読んだライブラリは、変わっていない式とコードにもう一度は呼ばない', async ({ page }) => {
        await open(page);
        await render(page, DOC);
        const container = page.locator('#a');
        await expect(container.locator('.stub-katex')).toHaveText(['a^2', 'b']);
        await expect(container.locator('.stub-hljs')).toHaveText('const x = 1;');
        expect(await update(page, DOC.replace('Root', 'Title'))).toEqual({ katex: [], hljs: [] });
        await expect(container.locator('.stub-katex')).toHaveText(['a^2', 'b']);
        await expect(container.locator('.stub-hljs')).toHaveText('const x = 1;');
        expect(await update(page, DOC.replace('$b$', '$c$'))).toEqual({ katex: ['c'], hljs: [] });
        await expect(container.locator('.stub-katex')).toHaveText(['a^2', 'c']);
    });

    test('読み込んだあとにページが自分のものへ替えたら、毎回呼ぶ', async ({ page }) => {
        await open(page);
        await render(page, DOC);
        await expect(page.locator('#a .stub-hljs')).toHaveText('const x = 1;');
        await page.evaluate(() => {
            const target = window as unknown as TestWindow & { katex: object };
            target.katex = { ...target.katex, renderToString: (tex: string) => (target.calls.katex.push(tex), `<b class="page-katex">${tex}</b>`) };
        });
        for (const title of ['One', 'Two']) {
            const calls = await update(page, DOC.replace('Root', title));
            expect({ katex: calls.katex, hljs: calls.hljs }).toEqual({ katex: ['a^2', 'b'], hljs: [] });
            await expect(page.locator('#a .page-katex')).toHaveText(['a^2', 'b']);
        }
    });

    test('ページが先に用意したライブラリは、読みに行かずに毎回呼ぶ', async ({ page }) => {
        const scripts: string[] = [];
        page.on('request', (request) => {
            if (request.url().startsWith('https://cdn.jsdelivr.net/') && request.url().endsWith('.js')) scripts.push(request.url());
        });
        await open(page);
        await page.addScriptTag({ content: MATH_STUB });
        await page.addScriptTag({ content: CODE_STUB });
        await render(page, DOC);
        for (const title of ['One', 'Two']) {
            const calls = await update(page, DOC.replace('Root', title));
            expect(calls.katex).toEqual(['a^2', 'b']);
            expect(calls.hljs).toHaveLength(1);
        }
        expect(scripts).toEqual([]);
    });
});
