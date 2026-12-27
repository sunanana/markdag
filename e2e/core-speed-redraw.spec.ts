// 数式とコードのライブラリを待つ間に原文を何度も差し替えても、読めたあとの描き直しを重ねないことを、本物の script の読み込みを通して確かめる。
// 省いてはいけない描き直し (呼び出し側の関数やフックがあるとき、ページが用意したライブラリ、別の読み込みのあと、失敗のあと) が残ることも見る。
// CDN への要求は page.route で止めておき、試験の決めた順で返す。実際の通信はしない。
import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { Harness } from './harness';
import type { MarkdagDiagram, RenderOptions } from '../src/index';

type Root = 'a' | 'b';
type RedrawWindow = Window & {
    harness: Harness;
    diagrams: Partial<Record<Root, MarkdagDiagram>>;
    // 最後まで描けた回数 (最初の描画は数えない)
    draws: Record<Root, number>;
    finished: string[];
    // 差し替えの KaTeX が、これから投げる回数
    failures: number;
};

const MATH = 'https://cdn.jsdelivr.net/npm/katex@0.16.18/dist/katex.min.js';
const CODE = 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js';
const STUBS: Record<string, string> = {
    [MATH]: `(typeof self !== 'undefined' ? self : this).katex = { version: '0.16.18', renderToString: (tex) => { if (window.failures > 0) { window.failures -= 1; throw new Error('broken katex'); } return '<b class="stub-katex">' + tex + '</b>'; } };`,
    [CODE]: `var hljs = function () { return { versionString: '11.11.1', getLanguage: () => true, highlight: (code) => ({ value: '<i class="stub-hljs">' + code + '</i>' }) }; }();`,
};
const REDRAW_FAILED = '飾りを読んだあとの描き直しに失敗しました';

const mathDoc = (title: string): string => ['# Root', '', `- ${title} $a^2$`, ''].join('\n');
const CODE_ITEM = ['- Code', '', '  ```js', '  const x = 1;', '  ```', ''].join('\n');
const bothDoc = (title: string): string => mathDoc(title) + CODE_ITEM;

interface Cdn {
    // 止めておいた応答を返し (fail なら失敗させ)、その読み込みを待っていたものが動き終わるまで待つ
    release(url: string, fail?: boolean): Promise<void>;
    // 描き直しの失敗を console.error に出した回数
    failures(): number;
    // 捕まえられなかった例外と拒否
    errors: string[];
}

async function open(page: Page): Promise<Cdn> {
    const errors: string[] = [];
    let failed = 0;
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
        if (message.type() === 'error' && message.text().includes(REDRAW_FAILED)) failed += 1;
    });
    const gates = Object.fromEntries(
        Object.keys(STUBS).map((url) => {
            let answer = (_fail: boolean): void => undefined;
            const answered = new Promise<boolean>((resolve) => (answer = resolve));
            return [url, { answer, answered }];
        }),
    );
    await page.route('https://cdn.jsdelivr.net/**', async (route: Route) => {
        const url = route.request().url();
        const gate = gates[url];
        if (gate === undefined) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
        if (await gate.answered) return route.abort();
        return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: STUBS[url] ?? '' });
    });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    const integrity = Object.fromEntries(Object.entries(STUBS).map(([url, body]) => [url, `sha384-${createHash('sha384').update(body).digest('base64')}`]));
    await page.evaluate((integrity) => {
        const target = window as unknown as RedrawWindow;
        Object.assign(target, { diagrams: {}, draws: { a: 0, b: 0 }, finished: [], failures: 0 });
        for (const [url, value] of Object.entries(integrity)) target.harness.overrideScriptIntegrity(url, value);
        for (const kind of ['load', 'error']) {
            document.addEventListener(
                kind,
                (event) => {
                    if (!(event.target instanceof HTMLScriptElement)) return;
                    const { src } = event.target;
                    // 待ちは次のタスクまでに全部動き終わる
                    setTimeout(() => target.finished.push(src));
                },
                true,
            );
        }
    }, integrity);
    return {
        release: async (url, fail = false) => {
            gates[url]?.answer(fail);
            await page.waitForFunction((url) => (window as unknown as RedrawWindow).finished.includes(url), url);
        },
        failures: () => failed,
        errors,
    };
}

// ブラウザの中で options を作る。関数は渡せないので名前で選ぶ
type OptionSet = 'none' | 'data' | 'hooks' | 'onLayout' | 'onChange' | 'layoutOverride' | 'hookRefs';

async function render(page: Page, markdown: string, set: OptionSet = 'none', root: Root = 'a'): Promise<void> {
    await page.evaluate(
        ({ markdown, set, root }) => {
            const target = window as unknown as RedrawWindow;
            const container = document.getElementById(root);
            if (!container) throw new Error(`#${root} がない`);
            const sets: Record<typeof set, RenderOptions> = {
                none: {},
                data: { theme: 'dark', legend: false, types: {}, icons: {}, hookRefs: {}, hooks: [], layoutOverride: null },
                hooks: { hooks: { onLayout: () => undefined } },
                onLayout: { onLayout: () => undefined },
                onChange: { onChange: () => undefined },
                layoutOverride: { layoutOverride: (graph) => ({ rects: new Map(graph.nodes.map((node, index) => [node.id, { x: 0, y: index * 60, width: 200, height: 40 }])), edges: [] }) },
                hookRefs: { hookRefs: { './hooks.js': { onLayout: () => undefined } } },
            };
            const diagram = target.harness.markdag.render(container, markdown, { animate: false, ...sets[set] });
            target.diagrams[root] = diagram;
            const { view } = diagram;
            const setDocument = view.setDocument.bind(view);
            view.setDocument = (...given) => {
                setDocument(...given);
                target.draws[root] += 1;
            };
        },
        { markdown, set, root },
    );
}

const update = (page: Page, markdown: string, root: Root = 'a'): Promise<void> =>
    page.evaluate(({ markdown, root }) => void (window as unknown as RedrawWindow).diagrams[root]?.update(markdown), { markdown, root });

// 前に数えてから描いた回数
const drawn = (page: Page, root: Root = 'a'): Promise<number> =>
    page.evaluate((root) => {
        const { draws } = window as unknown as RedrawWindow;
        const count = draws[root];
        draws[root] = 0;
        return count;
    }, root);

const math = (page: Page, root: Root = 'a') => page.locator(`#${root} .stub-katex`);
const code = (page: Page, root: Root = 'a') => page.locator(`#${root} .stub-hljs`);
const label = (page: Page, text: string, root: Root = 'a') => page.locator(`#${root} .mdag-content`).filter({ hasText: text });

// 同じ文書を差し替えて、待ちを合わせて count 個にする (最初の描画で 1 個)
async function wait(page: Page, count: number, docOf: (title: string) => string): Promise<void> {
    for (let turn = 1; turn < count; turn += 1) await update(page, docOf(`T${turn}`));
    expect(await drawn(page)).toBe(count - 1);
}

test.describe('読み込みを待つ間の描き直しを重ねない', () => {
    test('待つ間に 10 回差し替えても、読めたあとの描き直しは 1 回で、最後の原文に飾りが付く', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 11, mathDoc);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(label(page, 'T10')).toHaveCount(1);
        // 描き直したあとの差し替えはいつもどおり描く
        await update(page, mathDoc('Next'));
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        expect(cdn.errors).toEqual([]);
    });

    test('関数を含まない指定だけなら、同じく 1 回', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'), 'data');
        await wait(page, 4, mathDoc);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
    });

    test('初めから両方足りない文書は、両方の読み込みが終わったときの 1 回だけ', async ({ page }) => {
        const cdn = await open(page);
        await render(page, bothDoc('T0'));
        await wait(page, 4, bothDoc);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(0);
        await cdn.release(CODE);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(code(page)).toHaveText('const x = 1;');
    });

    test('数式を待つ間にコードを足した文書は、数式が先なら 2 回', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await update(page, bothDoc('T3'));
        await drawn(page);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(code(page)).toHaveCount(0);
        await cdn.release(CODE);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(code(page)).toHaveText('const x = 1;');
    });

    test('数式を待つ間にコードを足した文書は、コードが先なら 1 回', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await update(page, bothDoc('T3'));
        await drawn(page);
        await cdn.release(CODE);
        expect(await drawn(page)).toBe(0);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(code(page)).toHaveText('const x = 1;');
    });

    for (const [failing, order] of [
        [CODE, [MATH, CODE]],
        [CODE, [CODE, MATH]],
        [MATH, [MATH, CODE]],
        [MATH, [CODE, MATH]],
    ] as const) {
        const nameOf = (url: string): string => (url === MATH ? '数式' : 'コード');
        test(`${nameOf(failing)}だけ読めないとき (${order.map(nameOf).join('、')}の順) は、読めたほうだけ付けて 1 回`, async ({ page }) => {
            const cdn = await open(page);
            await render(page, bothDoc('T0'));
            await wait(page, 3, bothDoc);
            for (const url of order) await cdn.release(url, url === failing);
            expect(await drawn(page)).toBe(1);
            await expect(math(page)).toHaveCount(failing === MATH ? 0 : 1);
            await expect(code(page)).toHaveCount(failing === CODE ? 0 : 1);
            expect(cdn.errors).toEqual([]);
        });
    }

    test('最初の描き直しだけ投げたら、次の待ちが描き直し、残りは重ねない', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 4, mathDoc);
        await page.evaluate(() => void ((window as unknown as RedrawWindow).failures = 1));
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(1);
        expect(cdn.failures()).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(label(page, 'T3')).toHaveCount(1);
        expect(cdn.errors).toEqual([]);
    });
});

test.describe('省かない描き直し', () => {
    test('両方読めなかったときと、片付けたあとは描き直さない', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await render(page, bothDoc('B0'), 'none', 'b');
        await wait(page, 3, mathDoc);
        await page.evaluate(() => (window as unknown as RedrawWindow).diagrams.a?.destroy());
        await cdn.release(MATH, true);
        await cdn.release(CODE, true);
        expect(await drawn(page)).toBe(0);
        expect(await drawn(page, 'b')).toBe(0);
        await expect(label(page, 'B0', 'b')).toHaveCount(1);
        expect(cdn.errors).toEqual([]);
    });

    test('片付けた図は、読めても描き直さない', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await page.evaluate(() => (window as unknown as RedrawWindow).diagrams.a?.destroy());
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(0);
        expect(cdn.errors).toEqual([]);
    });

    for (const set of ['hooks', 'onLayout', 'onChange', 'layoutOverride', 'hookRefs'] as const) {
        test(`${set} を渡した図は、待ちの数だけ描き直す`, async ({ page }) => {
            const cdn = await open(page);
            await render(page, mathDoc('T0'), set);
            await wait(page, 3, mathDoc);
            await cdn.release(MATH);
            expect(await drawn(page)).toBe(3);
            await expect(math(page)).toHaveText('a^2');
        });
    }

    test('文書が宣言した規則があれば、待ちの数だけ描き直す', async ({ page }) => {
        const cdn = await open(page);
        const docOf = (title: string): string => ['---', 'markdag:', '    rules:', '        taskToggle:', '            requireUpstreamDone: true', '---', '', mathDoc(title)].join('\n');
        await render(page, docOf('T0'));
        await wait(page, 3, docOf);
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(3);
        await expect(math(page)).toHaveText('a^2');
    });

    test('待つ間にページが自分のライブラリを置いたら、待ちの数だけ描き直す', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await page.evaluate(() => Object.assign(window, { katex: { renderToString: (tex: string) => `<b class="page-katex">${tex}</b>` } }));
        await cdn.release(MATH, true);
        expect(await drawn(page)).toBe(3);
        await expect(page.locator('#a .page-katex')).toHaveText('a^2');
    });

    test('描き直しが投げ続けたら、待ちの数だけ試して今の図を残す', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await page.evaluate(() => void ((window as unknown as RedrawWindow).failures = 100));
        await cdn.release(MATH);
        expect(await drawn(page)).toBe(0);
        expect(cdn.failures()).toBe(3);
        await expect(label(page, 'T2')).toHaveCount(1);
        await expect(math(page)).toHaveCount(0);
        expect(cdn.errors).toEqual([]);
    });

    test('描き直しの途中で view の受け口が原文を差し替えても、最後の図は最新の原文', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await page.evaluate((markdown) => {
            const diagram = (window as unknown as RedrawWindow).diagrams.a;
            let changed = false;
            diagram?.view.addHooks({
                onLayout: () => {
                    if (changed) return;
                    changed = true;
                    diagram.update(markdown);
                },
            });
        }, mathDoc('Newest'));
        await cdn.release(MATH);
        await expect(label(page, 'Newest')).toHaveCount(1);
        await expect(math(page)).toHaveText('a^2');
        expect(await page.evaluate(() => (window as unknown as RedrawWindow).diagrams.a?.source)).toBe(mathDoc('Newest'));
        expect(cdn.errors).toEqual([]);
    });

    // owner の図の描き直しの途中 (view の受け口) で、図 a の原文を新しいものへ差し替え、その描画だけを投げさせる。
    // 図 a は、原文が新しく、図が前のままになる
    const failInside = (page: Page, owner: Root): Promise<void> =>
        page.evaluate(
            ({ markdown, owner }) => {
                const target = window as unknown as RedrawWindow;
                let changed = false;
                target.diagrams[owner]?.view.addHooks({
                    onLayout: () => {
                        if (changed) return;
                        changed = true;
                        target.failures = 1;
                        try {
                            target.diagrams.a?.update(markdown);
                        } catch {
                            target.finished.push('投げた');
                        }
                    },
                });
            },
            { markdown: mathDoc('Newest').replace('a^2', 'b'), owner },
        );
    const threw = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as RedrawWindow).finished.includes('投げた'));

    test('描き直しの途中の差し替えが投げたら、次の待ちが最新の原文で描き直す', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('T0'));
        await wait(page, 3, mathDoc);
        await failInside(page, 'a');
        await cdn.release(MATH);
        expect(await threw(page)).toBe(true);
        await expect(label(page, 'Newest')).toHaveCount(1);
        await expect(math(page)).toHaveText('b');
    });

    test('描き直したあとに、別の図の描き直しの中からの差し替えが投げたら、次の待ちが最新の原文で描き直す', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('A0'));
        await render(page, mathDoc('B0'), 'none', 'b');
        await update(page, mathDoc('A1'));
        await failInside(page, 'b');
        await cdn.release(MATH);
        expect(await threw(page)).toBe(true);
        await expect(label(page, 'Newest')).toHaveCount(1);
        await expect(math(page)).toHaveText('b');
        await expect(math(page, 'b')).toHaveText('a^2');
    });

    test('数式で描き直したあとに開いた詳細の中は、あとからコードが届いた描き直しで閉じる', async ({ page }) => {
        const cdn = await open(page);
        const head = ['---', 'markdag:', '    details:', '        display: always', '---', '', ''].join('\n');
        const details = ['- 項目', '', '  > <details><summary>見出し</summary>中身</details>', ''].join('\n');
        const withMath = head + mathDoc('M') + details;
        await render(page, withMath);
        await update(page, withMath + CODE_ITEM);
        await update(page, withMath);
        await cdn.release(MATH);
        await expect(math(page)).toHaveText('a^2');
        const inner = page.locator('#a details').filter({ visible: true });
        await expect(inner).toHaveCount(1);
        await inner.locator('summary').click();
        await expect(inner).toHaveAttribute('open', '');
        await cdn.release(CODE);
        await expect(inner).toHaveCount(1);
        await expect(inner).not.toHaveAttribute('open');
    });

    test('2 つの図は、それぞれの文書の待ちで描き直す', async ({ page }) => {
        const cdn = await open(page);
        await render(page, bothDoc('A'));
        await render(page, mathDoc('B'), 'none', 'b');
        await cdn.release(MATH);
        expect([await drawn(page, 'a'), await drawn(page, 'b')]).toEqual([0, 1]);
        await expect(math(page, 'b')).toHaveText('a^2');
        await cdn.release(CODE);
        expect([await drawn(page, 'a'), await drawn(page, 'b')]).toEqual([1, 0]);
        await expect(math(page)).toHaveText('a^2');
        await expect(code(page)).toHaveText('const x = 1;');
    });

    test('2 つの図の待ちが交互に並び、片方の 1 回目だけ投げても、その図の次の待ちで飾りが付く', async ({ page }) => {
        const cdn = await open(page);
        await render(page, mathDoc('A0'));
        await render(page, mathDoc('B0'), 'none', 'b');
        await update(page, mathDoc('A1'));
        await drawn(page);
        await page.evaluate(() => void ((window as unknown as RedrawWindow).failures = 1));
        await cdn.release(MATH);
        expect([await drawn(page, 'a'), await drawn(page, 'b')]).toEqual([1, 1]);
        expect(cdn.failures()).toBe(1);
        await expect(math(page)).toHaveText('a^2');
        await expect(label(page, 'A1')).toHaveCount(1);
        await expect(math(page, 'b')).toHaveText('a^2');
    });
});
