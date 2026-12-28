// 差分のある単体の HTML を、file:// で開いて確かめる: 図が render で差分を出したときと同じこと、外へ通信しないこと、読めない画像、
// ページの中だけでタスクを進めたとき。ページは、ビルド済みの入口で書き出す。DOM のある所での parsed の見分けは、ソースのまま確かめる
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { parse as parseYaml } from 'yaml';
import type { ParsedDocument, RenderOptions, StandaloneDiagram } from '../src/core';
import type { DiffInput } from '../src/diff/diff';
import type { buildStandaloneHtml as BuildStandaloneHtml, init as Init, StandaloneOptions } from '../src/standalone';
import type { DiffLabWindow } from './diff-view-harness';

type PageWindow = Window & { markdagStandalone: StandaloneDiagram };

// 1 × 1 の png
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const read = (path: string): string => readFileSync(resolve('testdata/diff-page', path), 'utf8');
const BEFORE: DiffInput = {
    source: read('before/plan.md'),
    types: { './types.yaml': parseYaml(read('before/types.yaml')) },
    icons: { './icons.yaml': parseYaml(read('before/icons.yaml')) },
    logos: { './logos/gh.svg': read('before/logos/gh.svg'), './logos/old.svg': read('before/logos/old.svg'), './logos/person.svg': read('before/logos/person.svg') },
};
const AFTER: StandaloneOptions = {
    source: read('after/plan.md'),
    types: { './types.yaml': parseYaml(read('after/types.yaml')) },
    iconAliases: { './icons.yaml': parseYaml(read('after/icons.yaml')) },
    icons: { './logos/gh.svg': read('after/logos/gh.svg'), './logos/new.svg': read('after/logos/new.svg') },
};

async function built(): Promise<(options: StandaloneOptions) => string> {
    const { buildStandaloneHtml, init } = (await import(pathToFileURL(resolve('dist/standalone.js')).href)) as { buildStandaloneHtml: typeof BuildStandaloneHtml; init: typeof Init };
    await init();
    return buildStandaloneHtml;
}

function writeFile(path: string, content: string | Buffer): string {
    const file = test.info().outputPath(path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return pathToFileURL(file).href;
}

// 書き出したページを開く。起きた通信と、開発者ツールに出た知らせも返す
async function openPage(page: Page, options: StandaloneOptions, path = 'page.html'): Promise<{ requested: string[]; logged: string[] }> {
    const html = (await built())({ lang: 'ja', view: { animate: false }, ...options });
    const url = writeFile(path, html);
    const requested: string[] = [];
    const logged: string[] = [];
    page.on('request', (request) => requested.push(request.url()));
    page.on('console', (message) => logged.push(message.text()));
    page.on('pageerror', (error) => logged.push(String(error)));
    await page.goto(url);
    await page.waitForFunction(() => 'markdagStandalone' in window);
    return { requested: requested.filter((item) => item !== url && !item.startsWith('data:')), logged };
}

// 図の中身 (ノード、残像、線、印) と、その中の数。表示位置は除く。測った数は、測ったときの倍率で最後の桁が変わる (17 と 17.01 など)
const drawing = async (page: Page, scope: string): Promise<{ parts: string[]; numbers: number[] }> => {
    const html = await page.evaluate(async (scope) => {
        const root = document.querySelector<HTMLElement>(scope);
        await Promise.all([...document.querySelectorAll('img')].map((image) => image.decode().catch(() => undefined)));
        for (let frame = 0; frame < 5; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        const canvas = root?.querySelector('.mdag-canvas')?.cloneNode(true) as HTMLElement;
        canvas.removeAttribute('style');
        return `${root?.hasAttribute('data-diff') ? '差分あり' : '差分なし'}${canvas.outerHTML}`;
    }, scope);
    const numbers: number[] = [];
    const text = html.replace(/(?<=[-"#(])mdag-?\d+(?=[-")])/g, 'N').replace(/-?\d+(?:\.\d+)?/g, (number) => {
        numbers.push(Number(number));
        return '~';
    });
    return { parts: text.split(/(?=<(?:div|path|g|svg|span|line|i)\b)/), numbers };
};

function expectSameDrawing(found: Awaited<ReturnType<typeof drawing>>, expected: Awaited<ReturnType<typeof drawing>>): void {
    expect(found.parts).toEqual(expected.parts);
    const far = found.numbers.filter((number, index) => !(Math.abs(number - (expected.numbers[index] ?? NaN)) <= 0.05));
    expect(far).toEqual([]);
}

const marksOf = (page: Page) =>
    page.evaluate(() => ({
        root: document.querySelector<HTMLElement>('.mdag-standalone')?.hasAttribute('data-diff'),
        nodes: [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node[data-diff]')].map((node) => `${node.dataset.id} ${node.dataset.diff}`),
        ghosts: [...document.querySelectorAll('.mdag-diff-ghost .mdag-content')].map((content) => content.textContent?.trim()),
        ghostLogos: [...document.querySelectorAll('.mdag-diff-ghost .mdag-icon:has(svg)')].map((element) => element.getAttribute('data-icon')),
        ins: [...document.querySelectorAll('.mdag-nodes > .mdag-node:not(.mdag-diff-ghost) .mdag-diff-ins')].map((element) => element.textContent),
        lines: [...document.querySelectorAll<SVGElement>('.mdag-diff-frame:first-child .mdag-diff-line, .mdag-diff-lines > .mdag-diff-line')].map((line) => `${line.dataset.line} ${line.dataset.diff}`).sort(),
    }));

test.describe('開いたページ', () => {
    test('render で差分を出したときと同じ図になり、外へ通信しない', async ({ page, browserName }) => {
        for (const name of ['new', 'old']) writeFile(`shots/${name}.png`, PICTURE);
        await page.route('**/e2e/shots/*.png', (route) => route.fulfill({ contentType: 'image/png', body: PICTURE }));
        const { requested, logged } = await openPage(page, { ...AFTER, diffFrom: BEFORE, hookScripts: { './badge.js': read('after/badge.js') } });
        const marks = await marksOf(page);
        expect(marks.root).toBe(true);
        expect(marks.nodes).toEqual(['3 changed', '4 changed', '5 added', '6 added', '7 moved', '9 changed', '10 changed']);
        // 相対パスのロゴは絵になり、図の置き場に頼るロゴは文字のまま
        expect(marks.ghosts).toEqual(['捨てたメモ  :k8s:', '↪ <b>太字</b>の項目']);
        expect(marks.ins).toEqual(expect.arrayContaining(['5']));
        // 消えたノードのロゴは、前のドキュメントの型と alias の表で決まる
        expect(marks.ghostLogos).toEqual(['old', 'person']);
        expect(marks.lines.length).toBeGreaterThan(0);
        // 本文の画像は書いてある URL のまま読みに行く。それ以外はページの外へ出ない
        const shortOf = (urls: string[]): string[] => urls.filter((url) => !url.startsWith('blob:')).map((url) => url.replace(/^file:.*(?=\/shots\/)/, '')).sort();
        const pictures = ['/shots/new.png', '/shots/old.png'];
        // Firefox の playwright は、http の通信は知らせるが、file: の読み込みを知らせない。画像を読めたことは、下で画像の要素から見る
        expect(shortOf(requested)).toEqual(browserName === 'firefox' ? [] : pictures);
        const loaded = await page.evaluate(async () => {
            const images = [...document.querySelectorAll('img')];
            await Promise.all(images.map((image) => image.decode()));
            return [...new Set(images.filter((image) => image.naturalWidth > 0).map((image) => image.currentSrc))];
        });
        expect(shortOf(loaded)).toEqual(pictures);
        // 図の置き場に頼るロゴは、消えたノードのものも、書き出すときに渡さなければ文字のままで、知らせに出る
        expect(logged).toEqual([expect.stringContaining('simple-icons:kubernetes')]);
        expect(logged[0]?.match(/warning|error/g)).toEqual(['warning']);
        const onPage = await drawing(page, '.mdag-standalone');

        await page.goto('/e2e/diff-view-harness.html');
        await page.waitForFunction(() => 'lab' in window);
        await page.evaluate(
            async ([before, { source = '', types, iconAliases, icons }, badge]) => {
                const { lab } = window as unknown as DiffLabWindow;
                // 図を置く要素の大きさをそろえる (倍率が変わると、測った位置の端数が変わる)
                document.head.insertAdjacentHTML('beforeend', '<style>#host { width: 100vw !important; height: 100vh !important; }</style>');
                const hook = (await import(/* @vite-ignore */ URL.createObjectURL(new Blob([badge], { type: 'text/javascript' })))) as Record<string, unknown>;
                const options: RenderOptions = { types, icons: iconAliases, logos: icons, hookRefs: { './badge.js': { ...hook } }, resolveIcon: () => null, diffFrom: before };
                lab.draw(source, options);
            },
            [BEFORE, AFTER, read('after/badge.js')] as const,
        );
        expectSameDrawing(await drawing(page, '#host'), onPage);
        expect(onPage.parts[0]).toBe('差分あり');
    });

    test('前と後と書き出す先が別のディレクトリで画像を読めなければ、代替文字になり、消えた画像は点線で囲む', async ({ page }) => {
        const doc = (rows: string[]): string => ['---', 'markdag: {}', '---', '# 計画', '', ...rows, ''].join('\n');
        const before = doc(['- 図 ![前の図](./shots/old.png) $a', '- ![消えた枝の図](./shots/gone.png)', '- 残る']);
        const after = doc(['- 図 ![後の図](./shots/new.png) $a', '- 残る']);
        writeFile('before/plan.md', before);
        writeFile('after/plan.md', after);
        const { requested } = await openPage(page, { source: after, diffFrom: before }, 'out/deep/page.html');
        const images = await page.evaluate(async () => {
            const all = [...document.querySelectorAll('img')];
            await Promise.all(all.map((image) => image.decode().catch(() => undefined)));
            return all.map((image) => {
                const { width, height } = image.getBoundingClientRect();
                const { outlineStyle } = getComputedStyle(image);
                const ghost = image.closest('.mdag-diff-ghost')?.querySelector('.mdag-box');
                return { src: image.getAttribute('src'), alt: image.alt, isRead: image.naturalWidth > 0, isSeen: width > 20 && height > 8, outlineStyle, ghost: ghost ? getComputedStyle(ghost).outlineStyle : null };
            });
        });
        // 枝ごと消えた画像は、残像の箱が点線になる
        expect(images).toEqual([
            { src: './shots/gone.png', alt: '消えた枝の図', isRead: false, isSeen: true, outlineStyle: 'none', ghost: 'dotted' },
            { src: './shots/old.png', alt: '前の図', isRead: false, isSeen: true, outlineStyle: 'dotted', ghost: null },
            { src: './shots/new.png', alt: '後の図', isRead: false, isSeen: true, outlineStyle: 'solid', ghost: null },
        ]);
        // 読みに行く先は、書き出した所からの相対。WebKit は、読めなかったファイルを通信として知らせない
        const places = ['deep/shots/gone.png', 'deep/shots/new.png', 'deep/shots/old.png'];
        expect(requested.map((url) => url.split('/out/').at(-1)).filter((place) => !places.includes(place ?? ''))).toEqual([]);
    });

    test('丸ごと消した詳細は、マウスカーソルを乗せると吹き出しに出る。前のドキュメントのロゴは絵で入り、既読にすると閉じて開かなくなる', async ({ page }) => {
        const HEAD = '---\nmarkdag:\n    icons:\n        old: ./old.svg\n---\n\n# 計画\n\n';
        const logo = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
        const { logged } = await openPage(page, {
            source: `${HEAD}- 項目\n- 次\n`,
            icons: {},
            diffFrom: { source: `${HEAD}- 項目\n    > :old: 前の **詳細** です\n- 次\n`, logos: { './old.svg': logo } },
        });
        const popover = page.locator('.mdag-popover');
        const box = page.locator('.mdag-node[data-id="2"] .mdag-box');
        await expect(popover).toBeHidden();
        await box.hover();
        await expect(popover).toBeVisible();
        const gone = popover.locator('.mdag-diff-gone[data-diff-only]');
        await expect(gone).toHaveText(/前の 詳細 です/);
        await expect(gone.locator('.mdag-icon svg')).toHaveCount(1);
        expect(await gone.locator('.mdag-diff-del').first().evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe('line-through');
        await page.evaluate(() => (window as unknown as { markdagStandalone: { view: { clearDiff: (ms: number) => Promise<void> } } }).markdagStandalone.view.clearDiff(0));
        await expect(popover).toBeHidden();
        await expect(page.locator('[data-diff-only], .mdag-node[data-has-details]')).toHaveCount(0);
        await page.mouse.move(1, 1);
        await box.hover();
        await page.waitForTimeout(500);
        await expect(popover).toBeHidden();
        expect(logged).toEqual([]);
    });

    test('画像の URL だけを書き換えた parsed では、書き換えた画像に印が付く', async ({ page }) => {
        const doc = (image: string): string => `# 計画\n\n- 図 ${image} です $a\n- 次\n`;
        const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>')}`;
        await page.goto('/e2e/diff-view-harness.html');
        await page.waitForFunction(() => 'lab' in window);
        const parsed = await page.evaluate(
            ([source, picture]) => {
                const parsed = (window as unknown as DiffLabWindow).lab.core.parseDocument(source);
                return { ...parsed, nodes: parsed.nodes.map((node) => ({ ...node, html: node.html.replace('./new.png', picture) })) };
            },
            [doc('![図](./new.png)'), picture] as const,
        );
        const { requested, logged } = await openPage(page, { source: doc('![図](./new.png)'), parsed, diffFrom: doc('') });
        const image = page.locator('.mdag-node[data-id="2"] img');
        await expect(image).toHaveAttribute('src', picture);
        await expect(image).toHaveClass(/mdag-diff-/);
        expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(40);
        expect((await marksOf(page)).nodes).toEqual(['2 changed']);
        expect([requested, logged]).toEqual([[], []]);
    });

    test('保存した開閉で開くと、閉じた枝の中の変化を開閉の丸に出す', async ({ page }) => {
        const doc = (last: string): string => `# 計画\n\n## 設計\n\n- 画面\n- ${last}\n\n## 作る\n`;
        await openPage(page, { source: doc('保存の形'), diffFrom: doc('保存の案'), state: { folded: [2] } });
        const fold = page.locator('.mdag-fold[data-id="2"]');
        await expect(fold).toHaveAttribute('data-diff', 'closed');
        await fold.click();
        await expect(page.locator('.mdag-node[data-id="4"]')).toBeVisible();
        expect((await marksOf(page)).nodes).toEqual(['4 changed']);
    });

    test('違いのない 2 つなら、差分を出さないページと同じ図になる', async ({ page }) => {
        const { source = '', types, iconAliases, icons } = AFTER;
        await openPage(page, { source, types, iconAliases, icons });
        const plain = await drawing(page, '.mdag-standalone');
        await openPage(page, { ...AFTER, diffFrom: { source, types, icons: iconAliases, logos: icons } }, 'same.html');
        expectSameDrawing(await drawing(page, '.mdag-standalone'), plain);
        expect(plain.parts[0]).toBe('差分なし');
    });
});

test.describe('ページの中でタスクを進める', () => {
    const doc = (rows: string[]): string => ['---', 'markdag:', "    tasks: { cycle: [' ', '/', 'x'] }", '---', '# 計画', '', ...rows, ''].join('\n');
    const BASE = doc(['- [ ] 画面の案 $a', '- [x] 保存 $b', '- 捨てた']);
    const NEXT = doc(['- [/] 画面の形 $a', '- [x] 保存 $b', '- [ ] 公開']);
    const task = (page: Page, id: number) => page.locator(`.mdag-nodes > .mdag-node[data-id="${id}"]:not(.mdag-diff-ghost)`);
    const toggle = (page: Page, id: number) => task(page, id).locator('.mdag-content').click();
    const clear = (page: Page, ms: number) => page.evaluate((ms) => void (window as unknown as PageWindow).markdagStandalone.view.clearDiff(ms), ms);
    const isShown = (page: Page) => page.evaluate(() => (window as unknown as PageWindow).markdagStandalone.view.getDiff() !== null);

    test('進めても、戻しても、同じ印が残り、記号は進めた状態になる', async ({ page }) => {
        const { logged } = await openPage(page, { source: NEXT, diffFrom: BASE, tasks: 'scratch' });
        const marks = await marksOf(page);
        expect(marks.nodes).toEqual(['2 changed', '4 added']);
        expect(marks.ghosts).toEqual(['捨てた']);
        const icon = () => task(page, 2).locator('.mdag-content svg').first().evaluate((element) => element.innerHTML);
        const icons = [await icon()];
        for (const [id, state] of [
            [2, 'done'],
            [4, 'doing'],
            [2, 'todo'],
            [2, 'doing'],
        ] as const) {
            await toggle(page, id);
            await expect(task(page, id)).toHaveAttribute('data-task', state);
            expect(await marksOf(page)).toEqual(marks);
            expect(await isShown(page)).toBe(true);
            icons.push(await icon());
        }
        // 2 番の記号: 作業中 → 完了 → (4 番を進めた) → 未完了 → 作業中
        expect(new Set(icons).size).toBe(3);
        expect(icons[4]).toBe(icons[0]);
        expect(icons[2]).toBe(icons[1]);
        expect(logged).toEqual([]);
    });

    test('既読の途中とあとに進めると、印は戻らない', async ({ page }) => {
        const nothing = { root: false, nodes: [], ghosts: [], ghostLogos: [], ins: [], lines: [] };
        await openPage(page, { source: NEXT, diffFrom: BASE, tasks: 'scratch' });
        await clear(page, 60_000);
        expect((await marksOf(page)).nodes.length).toBeGreaterThan(0);
        await toggle(page, 2);
        await expect(task(page, 2)).toHaveAttribute('data-task', 'done');
        expect(await marksOf(page)).toEqual(nothing);

        await openPage(page, { source: NEXT, diffFrom: BASE, tasks: 'scratch' }, 'again.html');
        await clear(page, 0);
        expect(await marksOf(page)).toEqual(nothing);
        await toggle(page, 4);
        await expect(task(page, 4)).toHaveAttribute('data-task', 'doing');
        expect(await marksOf(page)).toEqual(nothing);
        expect(await isShown(page)).toBe(false);
    });

    test('既定ではクリックしても進まず、印も変わらない', async ({ page }) => {
        await openPage(page, { source: NEXT, diffFrom: BASE });
        const marks = await marksOf(page);
        await toggle(page, 2);
        await expect(task(page, 2)).toHaveAttribute('data-task', 'doing');
        expect(await marksOf(page)).toEqual(marks);
    });
});

test.describe('フックで原文を書き換えるドキュメント', () => {
    const doc = (last: string): string => ['---', 'markdag:', '    hooks: { $ref: ./add.js }', '---', '# 計画', '', '- 画面', `- ${last}`, ''].join('\n');
    const ADD = "export function transformSource(context) { return context.source.replace('- 画面', '- 足した行\\n- 画面'); }";

    test('開いたページでは原文を書き換えず、比べたときの番号のまま印が付く', async ({ page }) => {
        const hookScripts = { './add.js': ADD };
        await openPage(page, { source: doc('保存の形'), hookScripts });
        await expect(page.locator('.mdag-node[data-id]')).toHaveCount(4);
        await openPage(page, { source: doc('保存の形'), hookScripts, diffFrom: doc('保存の案') }, 'diff.html');
        await expect(page.locator('.mdag-node[data-id]')).toHaveCount(3);
        expect((await marksOf(page)).nodes).toEqual(['3 changed']);
        await expect(page.locator('.mdag-node[data-id="3"]')).toContainText('保存の');
    });
});

test.describe('ブラウザの中で書き出す', () => {
    const SOURCE = ['---', 'markdag: {}', '---', '# "計画" & 画面', '', '- [ ] 図 ![図](./a.png "題\'s") と\u00a0"字"', '', '    > 詳細 ![b](b.png) <br> の `a "b"`', '', '- [先](https://example.com/?a=1&b=2) $x$', '', '- コード', '', '  ```js', '  const a = "<b>";', '  ```', '', '- 表', '', '  | a | b |', '  |---|--:|', '  | <img src=c.png alt=c> | 2 |', ''].join('\n');

    // 解析の結果を書き換えて書き出し、断ったときの文面を返す。通れば空の文字
    const refusal = (page: Page, change: string): Promise<string> =>
        page.evaluate(
            async ([source, change]) => {
                const { lab } = window as unknown as DiffLabWindow;
                const { renderStandalonePage } = (await import(/* @vite-ignore */ '/src/standalone/page.ts' as string)) as typeof import('../src/standalone/page');
                const edit = new Function('root', change) as (root: HTMLElement) => void;
                const rewrite = (html: string): string => {
                    const root = document.createElement('div');
                    root.innerHTML = html;
                    for (const image of root.querySelectorAll('img')) image.setAttribute('src', 'data:image/png;base64,AAAA');
                    edit(root);
                    return root.innerHTML;
                };
                const parsed: ParsedDocument = lab.core.parseDocument(source);
                const nodes = parsed.nodes.map((node) => ({ ...node, html: rewrite(node.html), details: node.details === null ? null : rewrite(node.details) }));
                if (nodes.every((node, index) => node.html === parsed.nodes[index]?.html)) throw new Error('書き方が 1 つも変わっていない');
                try {
                    const html = renderStandalonePage({ source, parsed: { ...parsed, nodes }, diffFrom: `${source}\n- 前だけ\n` }, { script: '', style: '' });
                    return html.includes('data:image/png') ? '' : '書き換えた画像が入っていない';
                } catch (error) {
                    return (error as Error).message;
                }
            },
            [SOURCE, change] as const,
        );

    test.beforeEach(async ({ page }) => {
        await page.goto('/e2e/diff-view-harness.html');
        await page.waitForFunction(() => 'lab' in window);
    });

    test('要素にしてから文字に戻した parsed も、画像の URL のほかが同じなら通る', async ({ page }) => {
        expect(await refusal(page, '')).toBe('');
    });

    test('文字、属性、要素が違えば断る', async ({ page }) => {
        for (const change of ["root.append('足した')", "root.querySelector('a')?.setAttribute('target', '_blank')", "root.querySelector('img')?.setAttribute('alt', '別')", "root.querySelector('img')?.remove()", "root.querySelector('td')?.setAttribute('src', 'x')"]) {
            expect(await refusal(page, change), change).toMatch(/parsed が、source を解析した結果と違います \(ノード \d「.*」の (html|details)\)/);
        }
    });

    test('飾りのライブラリが届く前と後の、どちらで解析した parsed も通る', async ({ page }) => {
        const outcomes = await page.evaluate(async (source) => {
            const { lab } = window as unknown as DiffLabWindow;
            const { renderStandalonePage } = (await import(/* @vite-ignore */ '/src/standalone/page.ts' as string)) as typeof import('../src/standalone/page');
            const plain = lab.core.parseDocument(source);
            const libraries = {
                katex: { renderToString: (tex: string) => `<span class="katex">${tex}</span>` },
                hljs: { getLanguage: () => true, highlight: (code: string) => ({ value: `<span class="hljs-x">${code.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>` }) },
            };
            Object.assign(window, libraries);
            const decorated = lab.core.parseDocument(source);
            const write = (parsed: ParsedDocument): string => renderStandalonePage({ source, parsed, diffFrom: source.replace('コード', '符号') }, { script: '', style: '' });
            const count = (html: string): number => html.match(/hljs-x/g)?.length ?? 0;
            return { isDecorated: JSON.stringify(decorated) !== JSON.stringify(plain), plain: count(write(plain)), decorated: count(write(decorated)) };
        }, SOURCE);
        // 前のドキュメントは、書き出すときに届いている飾りで解析する
        expect(outcomes).toEqual({ isDecorated: true, plain: 1, decorated: 2 });
    });

    // 1 つ前のドキュメントとの差分を、埋めた素材から描いた図と、原文から描いた図で比べる
    test('いろいろなドキュメントで、埋めた素材から描いた図が、render で差分を出した図と同じになる', async ({ page }) => {
        const sources = ['docs/examples', 'testdata/judge/corpus'].flatMap((dir) =>
            readdirSync(dir)
                .filter((name) => name.endsWith('.md'))
                .sort()
                .map((name) => [name, readFileSync(`${dir}/${name}`, 'utf8')] as const),
        );
        await page.route('https://example.com/*.png', (route) => route.fulfill({ contentType: 'image/png', body: PICTURE }));
        const found = await page.evaluate(async (sources) => {
            const { lab } = window as unknown as DiffLabWindow;
            const { renderStandalonePage, DATA_ID } = (await import(/* @vite-ignore */ '/src/standalone/page.ts' as string)) as typeof import('../src/standalone/page');
            // 地は描いた次のコマで、届いた画像の分は少し待ってから合わせ直すので、落ち着いてから読む
            const drawn = async (): Promise<{ text: string; numbers: number[]; ground: number[] }> => {
                const images = [...document.querySelectorAll<HTMLImageElement>('#host img')];
                await Promise.all(images.map((image) => image.decode().catch(() => undefined)));
                if (images.length > 0) await lab.sleep(400);
                for (let frame = 0; frame < 2; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
                const canvas = document.querySelector('#host .mdag-canvas')?.cloneNode(true) as HTMLElement;
                canvas.removeAttribute('style');
                // 地の範囲は、画面の矩形を図の座標に戻して決めるので、縮めた大きな図ほど端数の違いが大きくなる。分けて比べる
                const ground = canvas.querySelector<HTMLElement>('.mdag-ground');
                const area = (ground?.getAttribute('style')?.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
                ground?.removeAttribute('style');
                const numbers: number[] = [];
                const text = canvas.outerHTML.replace(/(?<=[-"#(])mdag-?\d+(?=[-")])/g, 'N').replace(/-?\d+(?:\.\d+)?/g, (number) => {
                    numbers.push(Number(number));
                    return '~';
                });
                return { text, numbers, ground: area };
            };
            const wrong: string[] = [];
            const farthest = { rest: 0, ground: 0 };
            const gapOf = (a: number[], b: number[]): number => (a.length === b.length ? Math.max(0, ...a.map((number, at) => Math.abs(number - (b[at] as number)))) : Infinity);
            let marks = 0;
            // 埋めた素材から描く側はスタイルシートを足さないので、先に 1 度描いてページに入れる
            lab.draw('# a\n');
            for (const [index, [name, source]] of sources.entries()) {
                const before = sources[(index + sources.length - 1) % sources.length]?.[1] ?? '';
                const html = renderStandalonePage({ source, diffFrom: before }, { script: '', style: '' });
                const data = JSON.parse(new DOMParser().parseFromString(html, 'text/html').getElementById(DATA_ID)?.textContent ?? '') as Parameters<typeof lab.core.mountStandalone>[1];
                const diagram = await lab.core.mountStandalone(lab.host(), { ...data, view: { animate: false } });
                const baked = await drawn();
                marks += document.querySelectorAll('#host [data-diff]').length;
                diagram.destroy();
                lab.draw(source, { diffFrom: before });
                const direct = await drawn();
                if (direct.text !== baked.text) wrong.push(name);
                farthest.ground = Math.max(farthest.ground, gapOf(direct.ground, baked.ground));
                if (direct.text === baked.text) farthest.rest = Math.max(farthest.rest, gapOf(direct.numbers, baked.numbers));
            }
            return { wrong, marks, farthest };
        }, sources);
        // 数字だけのグループの名前は、JSON を通すとキーの並びが先頭へ動き、名前を並べる順が変わる (差分を出さないページでも同じ)
        expect(found.wrong).toEqual(['edge-numeric-group-keys.md']);
        expect(found.farthest.rest).toBeLessThan(0.5);
        expect(found.farthest.ground).toBeLessThan(0.5);
        expect(found.marks).toBeGreaterThan(1000);
    });

    test('比べた素材があるのに parsed がなければ、図を描かずに断る', async ({ page }) => {
        const outcome = await page.evaluate(async (source) => {
            const { core, host } = (window as unknown as DiffLabWindow).lab;
            const container = host();
            const diff = { result: core.diffDocuments(source, source), base: { parsed: core.parseDocument(source) } };
            const message = await core.mountStandalone(container, { source, diff }).then(
                () => '',
                (error: Error) => error.message,
            );
            return { message, children: container.childElementCount };
        }, SOURCE);
        expect(outcome).toEqual({ message: 'diff を渡すときは parsed も要ります', children: 0 });
    });
});
