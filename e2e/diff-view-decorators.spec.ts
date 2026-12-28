// 既定の入口で、数式とコードのライブラリを待つ間に差分を出した図。読めたあとも差分が残り、残像の数式とコードにも飾りが付くことと、
// 差分を出している間は、読めたあとの描き直しを 1 回も省かないこと (差分がなければ重ねないこと) を確かめる。
// CDN への要求は page.route で止めておき、テストの決めた順で返す。実際の通信はしない。
import { createHash } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { Harness } from './harness';
import type { DocumentDiff, MarkdagDiagram } from '../src/index';

type DecoratorWindow = Window & {
    harness: Harness;
    diagram: MarkdagDiagram;
    // 最後まで描けた回数 (最初の描画は数えない)
    draws: number;
    finished: string[];
    kept: DocumentDiff | null;
};

const MATH = 'https://cdn.jsdelivr.net/npm/katex@0.16.18/dist/katex.min.js';
const CODE = 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js';
const STUBS: Record<string, string> = {
    [MATH]: `window.katex = { version: '0.16.18', renderToString: (tex) => '<b class="stub-katex">' + tex + '</b>' };`,
    [CODE]: `window.hljs = { versionString: '11.11.1', getLanguage: () => true, highlight: (code) => ({ value: '<i class="stub-hljs">' + code + '</i>' }) };`,
};

const doc = (...items: string[]): string => ['# Root', '', ...items, ''].join('\n');
const codeItem = (name: string, code: string): string => [`- ${name}`, '', '  ```js', `  ${code}`, '  ```', ''].join('\n');
// 待ちの数を決めるための、式が 1 つのドキュメント
const mathDoc = (title: string): string => doc(`- ${title} $a^2$`);
const BEFORE = doc('- Kept $k$', '- Gone $g$', codeItem('Archive', 'legacy();'));
const AFTER = doc('- Kept $k$', '- Added $n$', codeItem('Launch', 'const fresh = 2;'));

// 既定の入口の頁を開く。返す関数は、止めておいた応答を返し、その読み込みを待っていたものが動き終わるまで待つ
async function open(page: Page): Promise<(url: string) => Promise<void>> {
    const gates = Object.fromEntries(
        Object.keys(STUBS).map((url) => {
            let answer = (): void => undefined;
            const answered = new Promise<void>((resolve) => (answer = resolve));
            return [url, { answer, answered }];
        }),
    );
    await page.route('https://cdn.jsdelivr.net/**', async (route: Route) => {
        const url = route.request().url();
        const gate = gates[url];
        if (gate === undefined) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
        await gate.answered;
        return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: STUBS[url] ?? '' });
    });
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
    const integrity = Object.fromEntries(Object.entries(STUBS).map(([url, body]) => [url, `sha384-${createHash('sha384').update(body).digest('base64')}`]));
    await page.evaluate((integrity) => {
        const target = window as unknown as DecoratorWindow;
        Object.assign(target, { draws: 0, finished: [], kept: null });
        for (const [url, value] of Object.entries(integrity)) target.harness.overrideScriptIntegrity(url, value);
        document.addEventListener(
            'load',
            (event) => {
                if (!(event.target instanceof HTMLScriptElement)) return;
                const { src } = event.target;
                // 待ちは次のタスクまでに全部動き終わる
                setTimeout(() => target.finished.push(src));
            },
            true,
        );
    }, integrity);
    return async (url) => {
        gates[url]?.answer();
        await page.waitForFunction((url) => (window as unknown as DecoratorWindow).finished.includes(url), url);
    };
}

const render = (page: Page, markdown: string, diffFrom?: string): Promise<void> =>
    page.evaluate(
        ({ markdown, diffFrom }) => {
            const target = window as unknown as DecoratorWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            target.diagram = target.harness.markdag.render(container, markdown, { animate: false, ...(diffFrom === undefined ? {} : { diffFrom }) });
            const { view } = target.diagram;
            const setDocument = view.setDocument.bind(view);
            view.setDocument = (...given) => {
                setDocument(...given);
                target.draws += 1;
            };
        },
        { markdown, diffFrom },
    );

const update = (page: Page, markdown: string, diffFrom?: string): Promise<void> =>
    page.evaluate(
        ({ markdown, diffFrom }) => {
            const target = window as unknown as DecoratorWindow;
            target.diagram.update(markdown, diffFrom === undefined ? {} : { diffFrom });
            target.kept = target.diagram.getDiff();
        },
        { markdown, diffFrom },
    );

// 前に数えてから描いた回数
const drawn = (page: Page): Promise<number> =>
    page.evaluate(() => {
        const target = window as unknown as DecoratorWindow;
        const count = target.draws;
        target.draws = 0;
        return count;
    });

// 出している差分の、変わったノードの種類。出していなければ null
const shown = (page: Page): Promise<string[] | null> =>
    page.evaluate(() => {
        const diff = (window as unknown as DecoratorWindow).diagram.getDiff();
        return diff && [...diff.nodes.map((node) => node.status), ...diff.removed.map(() => 'removed')].sort();
    });

const texts = (page: Page, selector: string): Promise<string[]> => page.locator(selector).evaluateAll((elements) => elements.map((element) => (element.textContent ?? '').trim()));
const IN_NODES = '#a .mdag-node:not(.mdag-diff-ghost)';
const IN_GHOSTS = '#a .mdag-diff-ghost';

test.describe('飾りを待つ間に差分を出した図', () => {
    for (const [how, start] of [
        ['update に diffFrom を渡した', async (page: Page) => {
            await render(page, BEFORE);
            await update(page, AFTER, BEFORE);
        }],
        ['render に diffFrom を渡した', (page: Page) => render(page, AFTER, BEFORE)],
    ] as const) {
        test(`${how}図は、読めたあとも差分が残り、後のドキュメントにも残像にも数式とコードの飾りが付く`, async ({ page }) => {
            const release = await open(page);
            await start(page);
            const before = await shown(page);
            expect(before).toContain('added');
            expect(before).toContain('removed');
            expect(await texts(page, '#a .stub-katex, #a .stub-hljs')).toEqual([]);
            await release(MATH);
            await release(CODE);
            expect(await shown(page)).toEqual(before);
            expect(await texts(page, `${IN_NODES} .stub-katex`)).toEqual(['k', 'n']);
            expect(await texts(page, `${IN_GHOSTS} .stub-katex`)).toEqual(['g']);
            expect(await texts(page, `${IN_NODES} .stub-hljs`)).toEqual(['const fresh = 2;']);
            expect(await texts(page, `${IN_GHOSTS} .stub-hljs`)).toEqual(['legacy();']);
        });
    }

    test('前のドキュメントだけが数式とコードを使っていても、残像のために読んで飾りを付ける', async ({ page }) => {
        const release = await open(page);
        const plain = doc('- Kept');
        await render(page, plain);
        await update(page, plain, doc('- Kept', '- Gone $g$', codeItem('Archive', 'legacy();')));
        await release(MATH);
        await release(CODE);
        expect(await shown(page)).toEqual(['removed', 'removed']);
        expect(await texts(page, `${IN_GHOSTS} .stub-katex`)).toEqual(['g']);
        expect(await texts(page, `${IN_GHOSTS} .stub-hljs`)).toEqual(['legacy();']);
    });
});

test.describe('飾りが届いたあとの描き直しの数', () => {
    test('差分を出している間は、続けて届いても待ちの数だけ描き直し、差分は同じまま', async ({ page }) => {
        const release = await open(page);
        const both = mathDoc('T2') + codeItem('Code', 'const x = 1;');
        await render(page, mathDoc('T0'));
        await update(page, mathDoc('T1'), mathDoc('T0'));
        await update(page, both, mathDoc('T0'));
        expect(await drawn(page)).toBe(2);
        const isKept = (): Promise<boolean> =>
            page.evaluate(() => {
                const { diagram, kept } = window as unknown as DecoratorWindow;
                return kept !== null && diagram.getDiff() === kept;
            });
        await release(MATH);
        expect(await drawn(page)).toBe(2);
        expect(await isKept()).toBe(true);
        await release(CODE);
        // 数式が届いて描き直した 2 回も、描いたあとにコードを待つ
        expect(await drawn(page)).toBe(3);
        expect(await isKept()).toBe(true);
        expect(await texts(page, `${IN_NODES} .stub-hljs`)).toEqual(['const x = 1;']);
    });

    // どちらも待ちは 3 つ
    for (const [name, end] of [
        ['既読にしたあと', async (page: Page) => {
            await update(page, mathDoc('T2'), mathDoc('T1'));
            await page.evaluate(() => (window as unknown as DecoratorWindow).diagram.clearDiff(0));
        }],
        ['差分のない更新で差分が消えたあと', (page: Page) => update(page, mathDoc('T2'))],
    ] as const) {
        test(`${name}に届いたら、描き直しは 1 回`, async ({ page }) => {
            const release = await open(page);
            await render(page, mathDoc('T0'));
            await update(page, mathDoc('T1'), mathDoc('T0'));
            await end(page);
            expect(await shown(page)).toBeNull();
            await drawn(page);
            await release(MATH);
            expect(await drawn(page)).toBe(1);
            expect(await texts(page, '#a .stub-katex')).toEqual(['a^2']);
            await expect(page.locator(IN_NODES).filter({ hasText: 'T2' })).toHaveCount(1);
        });
    }

    test('薄れている途中に届いたら、消え終わってから 1 回だけ描き直す', async ({ page }) => {
        const release = await open(page);
        await render(page, mathDoc('T0'));
        await update(page, mathDoc('T1'), mathDoc('T0'));
        await update(page, mathDoc('T2'), mathDoc('T1'));
        await drawn(page);
        await page.evaluate(() => {
            const target = window as unknown as DecoratorWindow;
            void target.diagram.clearDiff(2000).then(() => target.finished.push('消え終わった'));
        });
        await release(MATH);
        expect(await page.evaluate(() => (window as unknown as DecoratorWindow).finished)).not.toContain('消え終わった');
        expect(await drawn(page)).toBe(0);
        await page.waitForFunction(() => (window as unknown as DecoratorWindow).finished.includes('消え終わった'));
        await expect(page.locator('#a .stub-katex')).toHaveText('a^2');
        expect(await drawn(page)).toBe(1);
    });

    test('描き直しの途中で差分付きの更新が入ったら、残りの待ちも描き直し、差分が残る', async ({ page }) => {
        const release = await open(page);
        await render(page, mathDoc('T0'));
        await update(page, mathDoc('T1'));
        await update(page, mathDoc('T2'));
        await drawn(page);
        await page.evaluate(
            ({ next, before }) => {
                const target = window as unknown as DecoratorWindow;
                let isUpdated = false;
                target.diagram.view.addHooks({
                    onLayout: () => {
                        if (isUpdated) return;
                        isUpdated = true;
                        target.diagram.update(next, { diffFrom: before });
                    },
                });
            },
            { next: doc('- Newest $b$'), before: doc('- Newest $b$', '- Gone $g$') },
        );
        await release(MATH);
        // 1 つ目の待ち、その中の更新、残りの待ち 2 つ
        expect(await drawn(page)).toBe(4);
        expect(await shown(page)).toEqual(['removed']);
        expect(await texts(page, `${IN_NODES} .stub-katex`)).toEqual(['b']);
        expect(await texts(page, `${IN_GHOSTS} .stub-katex`)).toEqual(['g']);
    });
});
