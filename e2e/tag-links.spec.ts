// タグの値のリンクを、ブラウザの図で確かめる: 描いた文字とリンク先 (ノード、吹き出し、GUI 編集、書き出した HTML)、押したときに移るだけで
// 図と編集の操作にならないこと、色と下線が題のリンクと同じこと、検索、差分の印。
// 図は開発サーバの src/、書き出した HTML は配布物と CLI で見る。先に npm run build と cargo build -p markdag-cli。
// リンクは、移る前に止めるか、通信を捕まえる。外へは出ない
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { buildStandaloneHtml as BuildStandaloneHtml, init as Init } from '../src/standalone';
import type { DiffLabWindow } from './diff-view-harness';

interface LinkClick {
    href: string;
    // 図か編集の層が、既定の動きを止めていたか
    prevented: boolean;
}

type LinkPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    editor: MarkdagEditor;
    // 押したリンク (移る前に止める)
    clicked: LinkClick[];
    // 受け口に届いた操作
    events: string[];
};

const CLI = resolve('target/debug/markdag');
const HEAD = '---\nmarkdag:\n    tags:\n        display: always\n---\n';
const doc = (body: string, display = 'always', direction: 'TB' | 'LR' = 'TB'): string => HEAD.replace('always', `${display}\n        direction: ${direction}`) + body;

// 書き方ごとの、図に出る文字とリンク先
const ROWS: Array<{ written: string; text: string; links: Array<[string, string]> }> = [
    { written: '#tagid:[1281@mbp](ter://tagid/1281)', text: '#tagid:1281@mbp', links: [['1281@mbp', 'ter://tagid/1281']] },
    { written: '#pr:[PR 12](https://example.com/12)', text: '#pr:PR 12', links: [['PR 12', 'https://example.com/12']] },
    { written: '#pr:https://example.com/12', text: '#pr:https://example.com/12', links: [['https://example.com/12', 'https://example.com/12']] },
    { written: '#tagid:ter://tagid/1281', text: '#tagid:ter://tagid/1281', links: [['ter://tagid/1281', 'ter://tagid/1281']] },
    { written: '#owner:[alice](https://a.b/x),bob', text: '#owner:alice,bob', links: [['alice', 'https://a.b/x']] },
    { written: '#tagid:46@sub1 #note:todo:fix #at:2026-12-30T17:45', text: '#tagid:46@sub1 #note:todo:fix #at:2026-12-30T17:45', links: [] },
];
const TABLE = `# 計画\n\n${ROWS.map(({ written }, index) => `- 項目 ${index} ${written}\n`).join('')}`;
const expected = ROWS.map(({ text, links }) => ({ text, links }));

const nth = (id: number, inner = ''): string => `.mdag-nodes > .mdag-node[data-id="${id}"] ${inner}`.trim();

let errors: string[] = [];
// 開発サーバの外への通信。全部ここで止めるので、リンクで移っても外へは出ない
let went: string[] = [];
const OUTSIDE = /^https?:\/\/(?!localhost[:/])/;

test.beforeEach(async ({ page }) => {
    errors = [];
    went = [];
    await page.context().route(OUTSIDE, (route) => {
        went.push(route.request().url());
        return route.abort();
    });
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.addStyleTag({ content: '#host { width: 1100px; height: 700px; } body { margin: 0; }' });
    await page.evaluate(() => {
        const target = window as unknown as LinkPage;
        target.clicked = [];
        target.events = [];
    });
});

test.afterEach(() => expect(errors).toEqual([]));

test('開発サーバの外への通信は、開く前に止まる', async ({ page }) => {
    await page.goto('https://markdag.invalid/').catch(() => undefined);
    expect(went).toEqual(['https://markdag.invalid/']);
});

const draw = (page: Page, source: string, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        ([source, options]) => {
            const target = window as unknown as LinkPage;
            target.diagram = target.lab.draw(source, options);
        },
        [source, options] as const,
    );
const edit = (page: Page, source: string, options: EditorOptions = {}): Promise<void> =>
    page.evaluate(
        ([source, options]) => {
            const target = window as unknown as LinkPage;
            target.editor = target.lab.edit(source, options);
        },
        [source, options] as const,
    );

// リンクは、ページの最後の受け口で控えて、移る前に止める
const holdLinks = (page: Page): Promise<void> =>
    page.evaluate(() => {
        for (const type of ['click', 'auxclick']) {
            window.addEventListener(type, (event) => {
                const link = event.composedPath().find((target) => target instanceof HTMLAnchorElement);
                if (!link) return;
                (window as unknown as LinkPage).clicked.push({ href: link.getAttribute('href') ?? '', prevented: event.defaultPrevented });
                event.preventDefault();
            });
        }
    });

// 見えているタグの行の、文字とリンク。<a> の中の文字と、行き先
// 縦に並ぶ行では、タグの間の空白が改行に替わることがあるので、空白にそろえて読む
const lineOf = (page: Page, selector: string): Promise<{ text: string; links: string[][] } | null> =>
    page.evaluate((selector) => {
        const line = [...document.querySelectorAll<HTMLElement>(selector)].find((item) => item.checkVisibility());
        return line ? { text: (line.textContent ?? '').replaceAll('\n', ' '), links: [...line.querySelectorAll('a')].map((link) => [link.textContent ?? '', link.getAttribute('href') ?? '']) } : null;
    }, selector);
const linesOf = async (page: Page, selectorOf: (id: number) => string): Promise<unknown[]> => {
    const lines: unknown[] = [];
    for (const index of ROWS.keys()) lines.push(await lineOf(page, selectorOf(index + 2)));
    return lines;
};
// 吹き出しを 1 つずつ開いて読む
const popoverLines = async (page: Page): Promise<unknown[]> => {
    const lines: unknown[] = [];
    for (const index of ROWS.keys()) {
        await page.locator(nth(index + 2, '.mdag-note-mark')).click();
        await expect(page.locator('.mdag-popover')).toHaveAttribute('data-id', String(index + 2));
        lines.push(await lineOf(page, '.mdag-popover-tags'));
        await page.locator(nth(index + 2, '.mdag-note-mark')).click();
    }
    return lines;
};

test.describe('描いた文字とリンク先', () => {
    test('表の 6 行が、ノードの中と吹き出しで同じになる。リンクの題は title に出る', async ({ page }) => {
        await draw(page, doc(TABLE));
        expect(await linesOf(page, (id) => nth(id, '.mdag-tags'))).toEqual(expected);
        await draw(page, doc(TABLE, 'click'));
        expect(await popoverLines(page)).toEqual(expected);
        await draw(page, doc('# R\n- a #pr:[PR 12](https://example.com/12 "題の <b> \'字\'"),[次](https://example.com/13)\n'));
        expect(await page.locator(nth(2, '.mdag-tags a')).evaluateAll((links) => links.map((link) => link.getAttribute('title')))).toEqual(['題の <b> \'字\'', null]);
    });

    test('GUI 編集でも同じになり、閲覧と切り替えてもリンクが残る', async ({ page }) => {
        await edit(page, doc(TABLE));
        expect(await linesOf(page, (id) => nth(id, '.mdag-tags'))).toEqual(expected);
        expect(await page.locator(nth(6, '.mdag-tag a')).count()).toBe(1);
        for (const mode of ['view', 'edit'] as const) {
            await page.evaluate((mode) => (window as unknown as LinkPage).editor.setMode(mode), mode);
            expect(await linesOf(page, (id) => nth(id, '.mdag-tags'))).toEqual(expected);
        }
        await edit(page, doc(TABLE, 'click'));
        expect(await popoverLines(page)).toEqual(expected);
    });

    test('値の " の囲みは <a> の外に出る。HTML に見える字は、字のまま出る', async ({ page }) => {
        await draw(page, doc('# R\n- a #u:"https://a.b/x,y",z\n- b #v:[<img src=x>&amp;](https://a.b/?a=1&b="2")\n'));
        expect(await lineOf(page, nth(2, '.mdag-tags'))).toEqual({ text: '#u:"https://a.b/x,y",z', links: [['https://a.b/x,y', 'https://a.b/x,y']] });
        expect(await page.locator('.mdag-tags img').count()).toBe(0);
        expect((await lineOf(page, nth(3, '.mdag-tags')))?.links).toHaveLength(1);
        // 行き先に実体参照に見える字があっても、解析した URL のまま
        const urls = ['https://a.b/?a=1&lt;b&amp;c', 'https://a.b/?q=&copy;&quot;', "https://a.b/?q='x'&#39;"];
        const hrefs = await page.evaluate((source) => {
            const { lab } = window as unknown as LinkPage;
            lab.draw(source);
            const parsed = lab.core.parseDocument(source).nodes.flatMap(({ tags }) => tags.flatMap(({ links = [] }) => links.map(({ href }) => href)));
            return { parsed, drawn: [...document.querySelectorAll('.mdag-tags a')].map((link) => link.getAttribute('href')) };
        }, doc(`# R\n${urls.map((url) => `- a #u:${url} #v:[x](${url.replaceAll('&', '&amp;')})\n`).join('')}`));
        expect(hrefs.parsed).toHaveLength(6);
        expect(hrefs.parsed.join()).toMatch(/&lt;.*&copy;/);
        expect(hrefs.drawn).toEqual(hrefs.parsed);
    });

    test('ロゴが遅れて届いても、リンクは残る', async ({ page }) => {
        const found = await page.evaluate(async (body) => {
            const { lab } = window as unknown as LinkPage;
            let arrive = (_svg: string): void => undefined;
            const source = `---\nmarkdag:\n    icons: { gh: "set:gh" }\n    tags: { keys: { pr: { icon: gh } } }\n---\n${body}`;
            lab.draw(source, { resolveIcon: () => new Promise((resolve) => (arrive = resolve)) });
            const seen = (): unknown => {
                const line = document.querySelector('.mdag-node[data-id="2"] .mdag-tags');
                return { text: line?.textContent, logos: line?.querySelectorAll('svg').length, links: [...(line?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href')) };
            };
            const before = seen();
            arrive(lab.svg(12));
            await lab.sleep(50);
            return [before, seen()];
        }, '# R\n- a #pr:[PR 12](https://example.com/12)\n');
        expect(found).toEqual([
            { text: '#pr:PR 12', logos: 0, links: ['https://example.com/12'] },
            { text: '#pr:PR 12', logos: 1, links: ['https://example.com/12'] },
        ]);
    });

    test('markdag/standalone で書き出した HTML でも同じになる', async ({ page }) => {
        const { buildStandaloneHtml, init } = (await import(pathToFileURL(resolve('dist/standalone.js')).href)) as { buildStandaloneHtml: typeof BuildStandaloneHtml; init: typeof Init };
        await init();
        const file = test.info().outputPath('page.html');
        writeFileSync(file, buildStandaloneHtml({ source: doc(TABLE), view: { animate: false } }));
        await page.goto(pathToFileURL(file).href);
        await expect(page.locator(nth(7, '.mdag-tags'))).toBeVisible();
        expect(await linesOf(page, (id) => nth(id, '.mdag-tags'))).toEqual(expected);
    });

    test('markdag html と markdag diff --html で書き出した HTML でも同じになる', async ({ page }) => {
        if (!existsSync(CLI)) throw new Error('target/debug/markdag がない (npm run build のあとに cargo build -p markdag-cli を実行する)');
        const [before, after, html] = ['before.md', 'after.md', 'out.html'].map((name) => test.info().outputPath(name)) as [string, string, string];
        writeFileSync(after, doc(TABLE));
        writeFileSync(before, doc(TABLE.replace('ter://tagid/1281)', 'ter://tagid/1280)').replace('[PR 12]', '[PR 11]')));
        for (const args of [['html', after, '-o', html], ['diff', before, after, '--html', html]]) {
            execFileSync(CLI, args);
            await page.goto(pathToFileURL(html).href);
            await expect(page.locator(nth(7, '.mdag-tags'))).toBeVisible();
            const lines = await page.evaluate((count) => {
                return Array.from({ length: count }, (_, index) => {
                    const line = document.querySelector(`.mdag-nodes > .mdag-node[data-id="${index + 2}"] .mdag-tags`)?.cloneNode(true) as HTMLElement;
                    for (const gone of line.querySelectorAll('[data-diff-only]')) gone.remove();
                    return { text: (line.textContent ?? '').replaceAll('\n', ' '), links: [...line.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')]) };
                });
            }, ROWS.length);
            expect(lines, args[0]).toEqual(expected);
        }
        expect(await page.locator(nth(3, '.mdag-diff-del')).allTextContents()).toEqual(['PR 11']);
    });
});

test.describe('リンクを押す', () => {
    const BODY = '# R\n- [ ] 作業 #tagid:[1281](https://example.com/12) #owner:[alice](https://a.b/x),bob\n    - 子\n- 隣\n';
    const HREF = 'https://example.com/12';
    // リンクを押して変わってはいけないもの
    const stateOf = (page: Page): Promise<unknown> =>
        page.evaluate(() => {
            const { events, editor, lab } = window as unknown as LinkPage;
            return {
                events: [...events],
                log: lab.log.filter((name) => name === 'onChange'),
                source: editor?.getSource() ?? null,
                task: document.querySelector<HTMLElement>('.mdag-node[data-id="2"]')?.dataset.task,
                nodes: [...document.querySelectorAll('.mdag-nodes > .mdag-node')].filter((node) => (node as HTMLElement).checkVisibility()).length,
                selected: document.querySelectorAll('[data-selected]').length,
                panels: [...document.querySelectorAll<HTMLElement>('[data-panel], .mdag-editor-name-input')].filter((panel) => panel.checkVisibility()).length,
                place: getComputedStyle(document.querySelector('.mdag-canvas') as Element).transform,
                pan: getComputedStyle(document.querySelector('.mdag-pan') as Element).transform,
            };
        });
    // 図を描き、相手のタグの行の指し方を返す。吹き出しは開いて固定しておく
    const open = async (page: Page, mode: 'view' | 'edit', place: 'node' | 'popover'): Promise<string> => {
        const source = doc(BODY, place === 'node' ? 'always' : 'click');
        await page.evaluate(
            ([source, mode]) => {
                const target = window as unknown as LinkPage;
                target.events.length = 0;
                target.clicked.length = 0;
                const { view } = mode === 'edit' ? (target.editor = target.lab.edit(source)) : (target.diagram = target.lab.draw(source));
                const names = ['onNodePointerDown', 'onNodeClick', 'onNodeDoubleClick', 'onToggleTask', 'onTagClick', 'onCanvasPointerDown', 'onCanvasClick', 'onFoldChange'];
                view.addHooks(Object.fromEntries(names.map((name) => [name, () => void target.events.push(name)])));
                target.lab.log.length = 0;
            },
            [source, mode] as const,
        );
        if (place === 'node') return nth(2, '.mdag-tags');
        await page.locator(nth(2, '.mdag-note-mark')).click();
        await expect(page.locator('.mdag-popover')).toBeVisible();
        return '.mdag-popover-tags';
    };

    for (const mode of ['view', 'edit'] as const) {
        for (const place of ['node', 'popover'] as const) {
            test(`${mode} の ${place}: 移るだけで、タスク、開け閉め、選択、タグの編集、パン、ズームを起こさない (修飾キー付きも)`, async ({ page, browserName }) => {
                await holdLinks(page);
                const line = await open(page, mode, place);
                const link = page.locator(`${line} a`).first();
                const before = await stateOf(page);
                for (const modifiers of [[], ['Shift'], ['ControlOrMeta'], ['Alt']] as Array<Array<'Shift' | 'ControlOrMeta' | 'Alt'>>) {
                    await link.click({ modifiers });
                    // Mac の Firefox は、Control を押したクリックをコンテキストメニューにすることがあるので、届いたクリックだけを見る
                    const clicked = await page.evaluate(() => (window as unknown as LinkPage).clicked.splice(0));
                    expect(clicked, `${browserName} ${modifiers}`).toEqual([{ href: HREF, prevented: false }]);
                    expect(await stateOf(page), `${modifiers}`).toEqual(before);
                }
                await link.click({ button: 'middle' });
                await link.dblclick();
                await page.waitForTimeout(300);
                expect(await stateOf(page), 'ダブルクリック').toEqual(before);
                // リンクから引いても、図は動かず、付け替えも始まらない
                await page.evaluate(() => window.addEventListener('dragstart', (event) => event.preventDefault()));
                await link.hover();
                await page.mouse.down();
                await page.mouse.move(700, 500, { steps: 5 });
                expect(await page.locator('.mdag-editor-ghost, .mdag-editor-marquee').count()).toBe(0);
                await page.mouse.up();
                expect(await stateOf(page), '引く').toEqual(before);
            });
        }
    }

    test('修飾キーのないクリックで、書いた URL へ移る (閲覧と編集、ノードと吹き出し)', async ({ page }) => {
        for (const mode of ['view', 'edit'] as const) {
            for (const place of ['node', 'popover'] as const) {
                const line = await open(page, mode, place);
                went = [];
                await page.locator(`${line} a`).first().click();
                await expect.poll(() => went, `${mode} ${place}`).toEqual([HREF]);
                // 止めた移動のあとに出る誤りのページは、ブラウザごとに違うので、開き直す
                await page.goto('/e2e/diff-view-harness.html');
                await page.waitForFunction(() => 'lab' in window);
                await page.evaluate(() => Object.assign(window, { clicked: [], events: [] }));
            }
        }
    });

    test('編集で、リンクのほかのタグの文字を押すと、タグの編集が開く', async ({ page }) => {
        await holdLinks(page);
        for (const place of ['node', 'popover'] as const) {
            const line = await open(page, 'edit', place);
            for (const [key, part] of [['tagid', '#tagid:'], ['owner', ',bob']] as const) {
                const at = await page.evaluate(
                    ([line, key, part]) => {
                        const tag = [...document.querySelectorAll(`${line} .mdag-tag[data-tag-key="${key}"]`)].find((item) => (item as HTMLElement).checkVisibility()) as Element;
                        const text = [...tag.childNodes].find((node) => node.textContent === part) as Text;
                        const range = document.createRange();
                        range.selectNodeContents(text);
                        const { left, top, width, height } = range.getBoundingClientRect();
                        return { x: left + width / 2, y: top + height / 2 };
                    },
                    [line, key, part] as const,
                );
                await page.mouse.click(at.x, at.y);
                await expect(page.locator('[data-panel="add"]'), `${place} ${part}`).toBeVisible();
                expect(await page.evaluate(() => (window as unknown as LinkPage).editor.getSelection()), place).toMatchObject({ nodes: [{ id: 2 }] });
                await page.keyboard.press('Escape');
                if (place === 'popover') await open(page, 'edit', place);
            }
        }
        expect(await page.evaluate(() => (window as unknown as LinkPage).clicked)).toEqual([]);
    });
});

test.describe('ロゴが遅れて届く', () => {
    const LOGOS = ['s', 'pr', 'bob', 'gone'];
    const TAGS = '#pr:[PR 12 の長い題名](https://example.com/12),[🚀 次](https://example.com/13) #s:x #o:[alice](https://a.b/x),"b c"';
    const BASE = '#pr:[PR 11](https://example.com/11),[🚀 次](https://example.com/13) #gone:z #o:[alice](https://a.b/y),"b c"';
    // 描く前から渡しておくロゴは相対パス、あとから届くロゴは set:name の形で書く
    const logoDoc = (tags: string, display: string, direction: 'TB' | 'LR', isGiven: boolean): string =>
        doc(`# R\n- 題 ${tags}\n- 隣\n`, display, direction).replace('markdag:\n    tags:\n', `markdag:\n    icons: { ${LOGOS.map((name) => `${name}: "${isGiven ? `./${name}.svg` : `x:${name}`}"`).join(', ')} }\n    tags:\n        keys: { pr: { icon: pr, multiple: true }, s: { icon: s }, o: { icons: { "b c": bob }, multiple: true }, gone: { icon: gone } }\n`);
    const cases = (['TB', 'LR'] as const).flatMap((direction) =>
        (['view', 'edit'] as const).flatMap((mode) => (['node', 'popover'] as const).flatMap((place) => (mode === 'view' ? [false, true] : [false]).map((isDiff) => ({ direction, mode, place, isDiff })))),
    );
    type Case = (typeof cases)[number];
    // 図を描き、相手のタグの行の指し方を返す。isGiven なら、ロゴを初めから渡す。texts は、今と前のタグ
    const open = async (page: Page, { direction, mode, place, isDiff }: Case, isGiven: boolean, texts = [TAGS, BASE]): Promise<string> => {
        const display = place === 'node' ? 'always' : 'click';
        const [source, before] = texts.map((tags) => logoDoc(tags, display, direction, isGiven)) as [string, string];
        await page.evaluate(
            ([source, before, mode, names]) => {
                const target = window as unknown as LinkPage;
                target.clicked.length = 0;
                const logos = Object.fromEntries(names.map((name) => [`./${name}.svg`, target.lab.svg(12)]));
                const options = { logos, ...(before === null ? {} : { diffFrom: { source: before, logos } }) };
                if (mode === 'edit') target.editor = target.lab.edit(source, options);
                else target.diagram = target.lab.draw(source, options);
            },
            [source, isDiff ? before : null, mode, isGiven ? LOGOS : []] as const,
        );
        if (place === 'node') return nth(2, '.mdag-tags');
        await page.locator(nth(2, '.mdag-note-mark')).click();
        await expect(page.locator('.mdag-popover')).toBeVisible();
        return '.mdag-popover-tags';
    };
    const arrive = async (page: Page, mode: Case['mode'], ...names: string[]): Promise<void> => {
        await page.evaluate(
            ([mode, names]) => {
                const { lab, editor, diagram } = window as unknown as LinkPage;
                for (const name of names) (mode === 'edit' ? editor : diagram).view.setIconSvg(`x:${name}`, lab.svg(12));
            },
            [mode, names] as const,
        );
        await page.waitForTimeout(80);
    };
    const htmlOf = (page: Page, line: string): Promise<string> => page.locator(line).evaluate((element) => element.outerHTML);
    const nameOf = ({ direction, mode, place, isDiff }: Case): string => `${direction} ${mode} ${place}${isDiff ? ' 差分' : ''}`;

    test('リンクのフォーカスは外れず、行の中身は、初めからロゴのある図と同じになる', async ({ page }) => {
        for (const item of cases) {
            const name = nameOf(item);
            const line = await open(page, item, true);
            const wanted = await htmlOf(page, line);
            expect(wanted.split('<svg').length - 1, name).toBeGreaterThanOrEqual(3);
            await open(page, item, false);
            const links = page.locator(`${line} a`);
            await links.nth(1).evaluate((link) => {
                link.focus();
                (window as unknown as LinkPage).events.length = 0;
                link.addEventListener('blur', () => (window as unknown as LinkPage).events.push('blur'));
            });
            const [first, held] = [await links.nth(0).elementHandle(), await links.nth(1).elementHandle()];
            // 1 つずつ届く。前に描いたロゴのある行にも、続けて足す
            for (const logo of LOGOS) await arrive(page, item.mode, logo);
            expect(await held?.evaluate((link) => link === document.activeElement), name).toBe(true);
            expect(await links.nth(0).evaluate((link, first) => link === first, first), name).toBe(true);
            expect(await page.evaluate(() => (window as unknown as LinkPage).events.splice(0)), name).toEqual([]);
            expect(await htmlOf(page, line), name).toBe(wanted);
        }
    });

    test('押している間に届いても、離したときにクリックになる', async ({ page }) => {
        await holdLinks(page);
        for (const item of cases) {
            const name = nameOf(item);
            // 差分では、変わった値の字を印が包み直すので、値の変わっていないリンクを押す
            const line = await open(page, item, false, ['#pr:[PR 12 の長い題名](https://example.com/12) #s:x', '#pr:[PR 12 の長い題名](https://example.com/12) #s:y']);
            // ロゴの幅だけ横へ動くので、動いたあとも同じリンクの上にある真ん中を押す
            const link = page.locator(`${line} a`);
            const { x, y, width, height } = (await link.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
            await page.mouse.move(x + width / 2, y + height / 2);
            await page.mouse.down();
            await arrive(page, item.mode, 's', 'pr');
            expect(await page.locator(`${line} svg`).count(), name).toBe(2);
            await page.mouse.up();
            expect(await page.evaluate(() => (window as unknown as LinkPage).clicked.map(({ href }) => href)), name).toEqual(['https://example.com/12']);
        }
    });
});

test.describe('見た目', () => {
    const NAMES = ['color', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'cursor', '-webkit-text-fill-color', 'text-shadow', 'filter', '-webkit-text-stroke-color'];
    // 同じノードの、題のリンクとタグのリンク
    const pair = (page: Page, id: number): Promise<string[][]> =>
        page.evaluate(
            ([id, names]) =>
                ['.mdag-content', '.mdag-tags'].map((part) => {
                    const style = getComputedStyle(document.querySelector(`.mdag-nodes > .mdag-node[data-id="${id}"] ${part} a`) as Element);
                    return names.map((name) => `${name}: ${style.getPropertyValue(name)}`);
                }),
            [id, NAMES] as const,
        );
    const same = async (page: Page, id: number, label: string): Promise<string[]> => {
        const [title, tag] = await pair(page, id);
        expect(tag, label).toEqual(title);
        return tag ?? [];
    };
    const LOOKS = '---\nmarkdag:\n    tasks: { dim: { states: [x] } }\n---\n# R\n- [ ] [題](https://a.b/1) #pr:[PR](https://a.b/2)\n- [x] [題](https://a.b/1) #pr:[PR](https://a.b/2)\n';

    // 縁取りの代わりの影は図の背景の色なので、隣の字に重なると、その字が欠ける。文字の並びを比べても分からない
    for (const direction of ['TB', 'LR'] as const) {
        test(`リンクの隣の字は、リンクのない同じ文字と同じように、欠けずに出る (${direction})`, async ({ page }) => {
            type Clip = { x: number; y: number; width: number; height: number };
            const show = (body: string): Promise<void> => draw(page, doc(`# R\n- 甲 ${body}\n`, 'always', direction), { theme: 'dark' });
            const clipsOf = async (parts: string[]): Promise<Clip[]> => {
                const clips: Clip[] = [];
                for (const part of parts) {
                    const clip = await page.evaluate(
                        ([selector, part]) => {
                            const line = document.querySelector(selector) as HTMLElement;
                            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
                            for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
                                const at = node.data.indexOf(part);
                                if (at < 0) continue;
                                const range = document.createRange();
                                range.setStart(node, at);
                                range.setEnd(node, at + part.length);
                                const { x, y, width, height } = range.getBoundingClientRect();
                                return { x, y, width, height };
                            }
                            throw new Error(`「${part}」がない`);
                        },
                        [nth(2, '.mdag-tags'), part] as const,
                    );
                    clips.push(clip);
                }
                return clips;
            };
            // 切り取った所の、背景より明るい画素を数える (隣の字の端が入るので、色によらない明るさで見る)
            const inksIn = async (clips: Clip[]): Promise<number[]> => {
                const inks: number[] = [];
                for (const clip of clips) {
                    const image = (await page.screenshot({ clip, scale: 'device' })).toString('base64');
                    inks.push(
                        await page.evaluate(async (image) => {
                            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
                            const canvas = Object.assign(document.createElement('canvas'), { width: drawn.width, height: drawn.height });
                            const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
                            pen.drawImage(drawn, 0, 0);
                            const { data } = pen.getImageData(0, 0, drawn.width, drawn.height);
                            let ink = 0;
                            for (let at = 0; at < data.length; at += 4) ink += Math.max(0, Math.max(...data.subarray(at, at + 3)) - 60);
                            return ink;
                        }, image),
                    );
                }
                return inks;
            };
            const parts = [':', ',b', direction === 'LR' ? ' #z:' : '#z:'];
            await show('#owner:[alice](https://a.b/x),bob #z:[PR](https://a.b/y)');
            // 測った幅は、文字のノードの分かれ方で変わるブラウザがあるので、どちらの図も同じ範囲を切り取る
            const clips = await clipsOf(parts);
            const linked = await inksIn(clips);
            await show('#owner:alice,bob #z:PR');
            const plain = await inksIn(clips);
            for (const [index, part] of parts.entries()) {
                expect(plain[index], part).toBeGreaterThan(100);
                expect((linked[index] as number) / (plain[index] as number), part).toBeGreaterThan(0.9);
            }
            // はみ出す影を切り取っていても、キーボードで選んだリンクの枠は切らない
            const clipPaths = (): Promise<string[]> => page.locator(nth(2, '.mdag-tags a')).evaluateAll((links) => links.map((link) => getComputedStyle(link).clipPath));
            await draw(page, doc('# R\n- 甲 #owner:[alice](https://a.b/x),bob #z:[PR](https://a.b/y)\n', 'always', direction));
            const [clipped] = await clipPaths();
            expect(clipped).toMatch(/^inset/);
            await page.locator(nth(2, '.mdag-tags a')).first().focus();
            expect(await clipPaths()).toEqual(['none', clipped]);
        });
    }

    for (const forcedColors of ['none', 'active'] as const) {
        test(`色と下線が、同じノードの題のリンクと同じ (forced-colors: ${forcedColors})`, async ({ page }) => {
            await page.emulateMedia({ forcedColors });
            await draw(page, LOOKS);
            await page.mouse.move(1090, 690);
            const normal = await same(page, 2, 'ふつう');
            const dimmed = await same(page, 3, '薄い');
            expect(dimmed).not.toEqual(normal);
            // マウスカーソルを乗せたリンクだけ色が変わる
            const colorOf = (selector: string): Promise<string> => page.locator(selector).evaluate((link) => getComputedStyle(link).color);
            const hovered: string[] = [];
            for (const part of ['.mdag-content a', '.mdag-tags a']) {
                await page.locator(nth(2, part)).hover();
                hovered.push(await colorOf(nth(2, part)));
            }
            expect(hovered[1]).toBe(hovered[0]);
            if (forcedColors === 'none') expect(normal[0]).not.toBe(`color: ${hovered[1]}`);
            // 選んだものから外れて薄いとき
            await page.mouse.move(1090, 690);
            await page.evaluate(() => {
                for (const node of document.querySelectorAll('.mdag-nodes > .mdag-node')) node.toggleAttribute('data-faded', true);
            });
            await same(page, 2, '強調の外');
        });

        test(`差分の中でも、題のリンクと同じ見え方になる (forced-colors: ${forcedColors})`, async ({ page }) => {
            await page.emulateMedia({ forcedColors });
            const line = (word: string): string => `[題](https://a.b/1) ${word} #pr:[PR](https://a.b/2)`;
            await draw(page, doc(`# R\n- ${line('後')}\n- ${line('同')}\n- [題](https://a.b/9) #pr:[PR](https://a.b/9)\n`), {
                diffFrom: doc(`# R\n- ${line('前')}\n- ${line('同')}\n- [題](https://a.b/1) #pr:[PR](https://a.b/2)\n`),
            });
            await page.mouse.move(1090, 690);
            const blurred = await same(page, 2, '変わったノードの、変わっていないリンク');
            await same(page, 3, '変わっていないノード');
            const kept = await same(page, 4, 'リンク先だけの変更');
            expect(kept).not.toEqual(blurred);
        });

        test(`消えたノードの残像でも、題のリンクと同じ見え方になる。強調に譲っている間も同じ (forced-colors: ${forcedColors})`, async ({ page }) => {
            await page.emulateMedia({ forcedColors });
            await draw(page, doc('# R\n- 残る\n'), { diffFrom: doc('# R\n- 残る\n- [題](https://a.b/1) #pr:[PR](https://a.b/2)\n') });
            const looks = (): Promise<string[][]> =>
                page.evaluate((names) => {
                    return ['.mdag-content', '.mdag-tags'].map((part) => {
                        const style = getComputedStyle(document.querySelector(`.mdag-diff-ghost[data-diff="removed"] ${part} a`) as Element);
                        return names.map((name) => `${name}: ${style.getPropertyValue(name)}`);
                    });
                }, NAMES);
            const [title, tag] = await looks();
            expect(tag).toEqual(title);
            await page.evaluate(() => document.querySelector('.markdag')?.setAttribute('data-diff-yield', ''));
            const [yielded, yieldedTag] = await looks();
            expect(yieldedTag).toEqual(yielded);
        });
    }
});

test.describe('検索', () => {
    test('描いた文字で見つかり、キーとリンクの両方に印が付く。URL の字では見つからない', async ({ page }) => {
        const found = await page.evaluate(async (source) => {
            const { lab } = window as unknown as LinkPage;
            const search = lab.core.attachSearch(lab.draw(source, { search: false }).view);
            search.open();
            const field = document.querySelector('.mdag-search input') as HTMLInputElement;
            const painted: Record<string, string> = {};
            for (const query of ['#tagid:1281', 'PR 12', 'alice,bob', 'ter://', 'example.com']) {
                field.value = query;
                field.dispatchEvent(new InputEvent('input', { bubbles: true }));
                await lab.sleep(400);
                const ranges = [...CSS.highlights.entries()].filter(([name]) => name.startsWith('mdag-search')).flatMap(([, highlight]) => [...highlight]);
                painted[`${query} の件数`] = document.querySelector('.mdag-search-count')?.textContent ?? '';
                painted[query] = ranges
                    .map((ends) => {
                        const range = document.createRange();
                        range.setStart(ends.startContainer, ends.startOffset);
                        range.setEnd(ends.endContainer, ends.endOffset);
                        return range.toString();
                    })
                    .join('|');
            }
            search.destroy();
            return painted;
        }, doc('# R\n- a #tagid:[1281](ter://tagid/1281)\n- b #pr:[PR 12](https://example.com/12)\n- c #owner:[alice](https://a.b/x),bob\n'));
        expect(Object.fromEntries(Object.entries(found).map(([query, text]) => [query, text.replaceAll('|', '')]))).toEqual({
            '#tagid:1281': '#tagid:1281',
            '#tagid:1281 の件数': '1 / 1',
            'PR 12': 'PR 12',
            'PR 12 の件数': '1 / 1',
            'alice,bob': 'alice,bob',
            'alice,bob の件数': '1 / 1',
            'ter://': '',
            'ter:// の件数': '0 件',
            'example.com': '',
            'example.com の件数': '0 件',
        });
    });
});

test.describe('差分', () => {
    // 前と後のタグ。リンクを付けた形と、同じ値をリンクなしで書いた形
    const PAIRS: Array<{ name: string; linked: [string, string]; plain: [string, string] }> = [
        { name: '値を替える', linked: ['#pr:[a](https://a.b/1)', '#pr:[b](https://a.b/2)'], plain: ['#pr:a', '#pr:b'] },
        { name: 'リンクのある値を足す', linked: ['#o:x', '#o:x,[y](https://a.b/1)'], plain: ['#o:x', '#o:x,y'] },
        { name: 'リンクの後ろの値を消す', linked: ['#o:[x](https://a.b/1),y,z', '#o:[x](https://a.b/1),z'], plain: ['#o:x,y,z', '#o:x,z'] },
        { name: '行の終わりのリンクの後ろの値を消す', linked: ['#o:[x](https://a.b/1),y', '#o:[x](https://a.b/1)'], plain: ['#o:x,y', '#o:x'] },
        { name: 'リンクのある値を消す', linked: ['#o:[x](https://a.b/1),y', '#o:y'], plain: ['#o:x,y', '#o:y'] },
        { name: '頭の値を替える', linked: ['#o:[x](https://a.b/1),y #p:1', '#o:[w](https://a.b/2),y #p:1'], plain: ['#o:x,y #p:1', '#o:w,y #p:1'] },
        { name: '値を全部消す', linked: ['#o:[x](https://a.b/1),y', '#o'], plain: ['#o:x,y', '#o'] },
        { name: 'タグを丸ごと足す', linked: ['#p:1', '#p:1 #owner:[alice](https://a.b/x),bob'], plain: ['#p:1', '#p:1 #owner:alice,bob'] },
        { name: 'タグを丸ごと足す (リンクが前後)', linked: ['#p:1', '#p:1 #owner:[a](https://a.b/x),bob,[c](https://a.b/y) #z'], plain: ['#p:1', '#p:1 #owner:a,bob,c #z'] },
        { name: 'タグを丸ごと消す', linked: ['#p:1 #owner:[alice](https://a.b/x),bob', '#p:1'], plain: ['#p:1 #owner:alice,bob', '#p:1'] },
        { name: 'タグを全部消す', linked: ['#owner:[alice](https://a.b/x),bob', ''], plain: ['#owner:alice,bob', ''] },
        { name: '同じ値を 2 つ書く', linked: ['#o:[x](https://a.b/1),x', '#o:[x](https://a.b/1),w,x'], plain: ['#o:x,x', '#o:x,w,x'] },
    ];
    // 1 字ごとの印 (i 増えた、d 消えた、. なし)
    const marksIn = (page: Page, selector: string): Promise<string | null> =>
        page.evaluate((selector) => {
            const line = document.querySelector(selector);
            if (!line) return null;
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            let [text, marks] = ['', ''];
            for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
                const kind = node.parentElement?.closest('.mdag-diff-ins') ? 'i' : node.parentElement?.closest('.mdag-diff-del') ? 'd' : '.';
                text += node.data;
                marks += kind.repeat(node.length);
            }
            // 縦に並ぶ行では、タグの間の空白が改行に替わることがある
            return `${text.replaceAll('\n', ' ')}\n${marks}`;
        }, selector);

    test('リンクの表示に改行の字があっても、1 つのタグは 1 行のままで、後ろのタグの印は同じ字に付く', async ({ page }) => {
        for (const [entities, spaces] of [
            ['&#13;&#10;', '  '],
            ['&#8232;', ' '],
            ['&#8233;', ' '],
        ] as const) {
            const source = (value: string, direction: 'TB' | 'LR', between: string): string => doc(`# R\n- 甲 #k:[a${between}b](https://a.b/1) #p:${value}\n`, 'always', direction);
            for (const direction of ['TB', 'LR'] as const) {
                const heights: number[] = [];
                for (const between of [entities, spaces]) {
                    await draw(page, source('2', direction, between), { diffFrom: source('1', direction, between) });
                    expect(await marksIn(page, nth(2, '.mdag-tags')), `${direction} ${entities}`).toBe(`#k:a${spaces}b #p:12\n${'.'.repeat(9 + spaces.length)}di`);
                    // <a> の字の並ぶ行の数
                    expect(await page.locator(nth(2, '.mdag-tags a')).evaluate((link) => link.getClientRects().length), `${direction} ${entities}`).toBe(1);
                    heights.push(await page.locator(nth(2, '.mdag-tags')).evaluate((line) => line.getBoundingClientRect().height));
                }
                expect(heights[0], `${direction} ${entities}`).toBe(heights[1]);
            }
        }
    });

    test('リンクのある行の値に U+0000 があっても、印は同じ字に付く', async ({ page }) => {
        for (const direction of ['TB', 'LR'] as const) {
            const source = (tags: string): string => doc(`# R\n- 甲 ${tags}\n`, 'always', direction);
            await draw(page, source('#k:a\0b #m:[2](https://a.b/2)'), { diffFrom: source('#k:z #m:1') });
            expect(await marksIn(page, nth(2, '.mdag-tags')), direction).toBe('#k:za\uFFFDb #m:12\n...diii....di');
            await draw(page, source('#k:a\0b #m:[2](https://a.b/2)'), { diffFrom: source('#k:a\0b #m:[1](https://a.b/1)') });
            expect(await marksIn(page, nth(2, '.mdag-tags')), direction).toBe('#k:a\uFFFDb #m:12\n..........di');
        }
    });

    for (const place of ['ノード', '編集のノード', '吹き出し'] as const) {
        test(`値の変わったタグの印は、リンクのない同じ値と同じ字に付く。消えた値はリンクの外に出る。差分を閉じると元に戻る (${place})`, async ({ page }) => {
            const [display, selector] = place === '吹き出し' ? (['click', '.mdag-popover-tags'] as const) : (['always', nth(2, '.mdag-tags')] as const);
            const show = async (before: string | null, after: string): Promise<void> => {
                const options = before === null ? {} : { diffFrom: doc(`# R\n- 甲 ${before}\n`, display) };
                const source = doc(`# R\n- 甲 ${after}\n`, display);
                await (place === '編集のノード' ? edit(page, source, options) : draw(page, source, options));
                if (place === '吹き出し' && (await page.locator(nth(2, '.mdag-note-mark')).count()) > 0) await page.locator(nth(2, '.mdag-note-mark')).click();
            };
            const htmlOf = (): Promise<string | null> => page.evaluate((selector) => document.querySelector(selector)?.innerHTML ?? null, selector);
            for (const { name, linked, plain } of PAIRS) {
                await show(null, linked[1]);
                const undiffed = await htmlOf();
                await show(...plain);
                const want = await marksIn(page, selector);
                expect(want, name).toMatch(/[id]/);
                await show(...linked);
                expect(await marksIn(page, selector), name).toBe(want);
                expect(await page.locator(`${selector} a .mdag-diff-del, ${selector} .mdag-diff-del a`).count(), name).toBe(0);
                await page.evaluate((isEdit) => {
                    const { diagram, editor } = window as unknown as LinkPage;
                    return (isEdit ? editor : diagram).clearDiff(0);
                }, place === '編集のノード');
                expect(await htmlOf(), name).toBe(undiffed);
            }
        });
    }

    for (const direction of ['TB', 'LR'] as const) {
        test(`リンク先だけの変更は、印を付けず、そのタグだけをぼかさないで残し、一覧に出す (${direction})`, async ({ page }) => {
            const [before, after] = [1, 2].map((number) => doc(`# R\n- 甲 #same:x #pr:[PR 12](https://a.b/${number}),y\n`, 'always', direction)) as [string, string];
            await draw(page, after, { diffFrom: before });
            const found = await page.evaluate(() => {
                const { diagram } = window as unknown as LinkPage;
                const line = document.querySelector('.mdag-node[data-id="2"] .mdag-tags') as HTMLElement;
                const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
                const texts: Array<[string, boolean]> = [];
                for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                    const { textShadow } = getComputedStyle(node.parentElement as Element);
                    texts.push([node.nodeValue ?? '', textShadow === 'none']);
                }
                const diff = diagram.getDiff() as NonNullable<ReturnType<MarkdagDiagram['getDiff']>>;
                return { texts, marks: document.querySelectorAll('.mdag-diff-ins, .mdag-diff-del, .mdag-diff-chip').length, changes: diff.nodes.map(({ id, status }) => [id, status]), list: [diff, diagram.getVisibleDiff()?.nodes] };
            });
            expect(found.texts).toEqual([...(direction === 'LR' ? [['#same:x ', false]] : [['#same:x', false], [' ', false]]), ['#pr:', true], ['PR 12', true], [',y', true]]);
            expect(found.marks).toBe(0);
            expect(found.changes).toEqual([[2, 'changed']]);
            expect(found.list).toMatchObject([
                { nodes: [{ tags: [{ key: 'pr', status: 'changed', added: [], removed: [], links: [{ value: 'PR 12', from: { href: 'https://a.b/1' }, to: { href: 'https://a.b/2' } }] }] }] },
                [{ id: 2, shown: [{ kind: 'tag-link', surface: 'tags' }] }],
            ]);
            await page.evaluate(() => (window as unknown as LinkPage).diagram.clearDiff(0));
            expect(await page.locator('.mdag-diff-kept').count()).toBe(0);
            const pr = '#pr:<a href="https://a.b/2">PR 12</a>,y';
            expect(await page.locator(nth(2, '.mdag-tags')).innerHTML()).toBe(direction === 'LR' ? `#same:x ${pr}` : `<span class="mdag-tag" data-tag-key="same">#same:x</span> <span class="mdag-tag" data-tag-key="pr">${pr}</span>`);
        });
    }

    test('タグを隠していても、リンク先だけの変更では「タグ」の短い文字を出さない。値の変化もあれば出す', async ({ page }) => {
        for (const display of ['never', 'hover', 'click']) {
            const [before, after] = [1, 2].map((number) => doc(`# R\n- 甲 #pr:[PR](https://a.b/${number})\n- 乙 #pr:[PR](https://a.b/${number}),v${number}\n`, display)) as [string, string];
            await draw(page, after, { diffFrom: before });
            expect(await page.locator(nth(2, '.mdag-diff-chip')).allTextContents(), display).toEqual([]);
            expect(await page.locator(nth(3, '.mdag-diff-chip')).allTextContents(), display).toEqual(['タグ']);
        }
    });

    test('消えたノードと動いたノードの写しでは、リンクの行き先を外す', async ({ page }) => {
        const linked = '#pr:[PR 12](https://a.b/1 "題")';
        const before = doc(`# R\n- 甲\n    - 動く項目 ${linked}\n- 乙\n    - 消える項目 ${linked}\n`);
        await draw(page, doc(`# R\n- 甲\n- 乙\n    - 動く項目 ${linked}\n`), { diffFrom: before, animate: true });
        const copies = page.locator(':is(.mdag-diff-ghost[data-diff="removed"], .mdag-diff-copy) .mdag-tags a');
        await expect(copies).toHaveCount(2);
        expect(await copies.evaluateAll((links) => links.map((link) => [link.textContent, link.getAttributeNames()]))).toEqual([['PR 12', []], ['PR 12', []]]);
        expect(await page.locator('.mdag-nodes > .mdag-node .mdag-tags a[href]').count()).toBe(1);
    });
});
