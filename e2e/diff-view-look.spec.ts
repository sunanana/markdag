// 差分を出している図の見た目と動きを、ブラウザの図で確かめる: 色の変数、ぼかしと薄さ、印が縁取りに隠れないこと、動きの位相と、
// 動かすもの (重さに効く)、箱の大きさに効かないこと、薄れ方、動きを減らす設定、強制カラー、ズームの代わりの絵
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagDiagram, RenderOptions } from '../src/core';
import type { DiffLabWindow } from './diff-view-harness';

type LookPage = DiffLabWindow & {
    diagram: MarkdagDiagram;
    // 差分の動きのうち、今動いているもの (`クラス か 要素名: 動きの名前`)
    moving: () => string[];
    styleOf: (selector: string, name: string, pseudo?: string) => string;
    nodeOf: (name: string) => HTMLElement;
    idOf: (name: string) => number;
    // 次に描き終わるまで待つ
    painted: () => Promise<void>;
    boxes: () => string[];
};

const HEAD = `---
markdag:
    legend: { display: [] }
    tasks: { dim: { states: ['x'] } }
    groups:
        be: { label: 裏, color: "rgb(200, 0, 0)" }
        fe: { label: 表, color: "rgb(0, 0, 200)" }
        ops: { label: 運用 }
RELATIONS---

# 計画

`;
const doc = (body: string, ...relations: string[]): string => HEAD.replace('RELATIONS', relations.length === 0 ? '' : `    relations:\n        depends:\n${relations.map((relation) => `            - ${relation}\n`).join('')}`) + body;

const BEFORE = doc(
    `- 変わらない $a
    - 子
- 前の 見出し です $b
- [ ] 進める タスク
- [x] 済んだ タスク
- [x] 済んだ 前の タスク
- 節目に する
- **節目を やめる**
- 組に 入る %fe
- 組から 出る %fe %be
- 札 #env:one
- 消える $c
    - 消える 子
- 動く 項目 $e
- 受け手 $d
- 終わり $z
`,
    '$a --> $d',
    '$b --> $z',
    '$c --> $z',
);
const AFTER = doc(
    `- 変わらない $a
    - 子
- 後の 見出し です $b
- [x] 進める タスク
- [x] 済んだ タスク
- [x] 済んだ 後の タスク
- **節目に する**
- 節目を やめる
- 組に 入る %fe %be
- 組から 出る %fe
- 札 #env:two
- 受け手 $d
    - 動く 項目 $e
- 足す $f
- 終わり $z
`,
    '$a --> $d',
    '$a --> $f',
);

test.beforeEach(async ({ page }) => {
    await page.goto('/e2e/diff-view-harness.html');
    await page.waitForFunction(() => 'lab' in window);
    await page.evaluate(() => {
        const nodes = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')];
        const nameOf = (node: Element): string => {
            const content = node.querySelector('.mdag-content')?.cloneNode(true) as Element | undefined;
            content?.querySelectorAll('[data-diff-only]').forEach((element) => element.remove());
            return (content?.textContent ?? '').trim();
        };
        const nodeOf = (name: string): HTMLElement => {
            const found = nodes().find((node) => nameOf(node) === name);
            if (!found) throw new Error(`${name} がない: ${nodes().map(nameOf).join(' / ')}`);
            return found;
        };
        Object.assign(window, {
            nodeOf,
            idOf: (name: string) => Number(nodeOf(name).dataset.id),
            styleOf: (selector: string, name: string, pseudo?: string) => {
                const element = document.querySelector(selector);
                if (!element) throw new Error(`${selector} がない`);
                return getComputedStyle(element, pseudo).getPropertyValue(name);
            },
            moving: () =>
                document
                    .getAnimations()
                    .filter((animation) => animation.playState === 'running')
                    .map((animation) => {
                        const { target, pseudoElement } = animation.effect as KeyframeEffect;
                        const names = target?.getAttribute('class')?.split(' ') ?? [];
                        return `${names.find((name) => name.startsWith('mdag-diff-')) ?? names[0] ?? target?.localName}${pseudoElement ?? ''}: ${(animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty ?? 'JS'}`;
                    }),
            painted: () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
            boxes: () =>
                [...document.querySelectorAll<HTMLElement>('.mdag-node .mdag-box')]
                    .filter((box) => box.closest('.mdag-diff-copies') === null && box.offsetWidth > 0)
                    .map((box) => `${box.textContent} ${box.offsetWidth}x${box.offsetHeight} ${box.scrollWidth}x${box.scrollHeight} ${box.closest<HTMLElement>('.mdag-node')?.style.transform}`),
        });
    });
});

const draw = (page: Page, before = BEFORE, after = AFTER, options: RenderOptions = {}): Promise<void> =>
    page.evaluate(
        async ([before, after, options]) => {
            const target = window as unknown as LookPage;
            target.diagram = target.lab.draw(after as string, { ...(options as RenderOptions), diffFrom: before as string });
            await target.painted();
        },
        [before, after, options] as const,
    );
// 変わったノードの文字が、元のまま描かれているか、ぼけた影だけになっているか
const textLooks = (page: Page): Promise<string[]> =>
    page.evaluate(() => {
        const looks: string[] = [];
        const walker = document.createTreeWalker(document.querySelector('.mdag-nodes') as Element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent?.trim();
            const parent = node.parentElement as HTMLElement;
            if (!text || parent.closest('[data-diff]')?.classList.contains('mdag-node') !== true || parent.getClientRects().length === 0) continue;
            const style = getComputedStyle(parent);
            const isClear = style.webkitTextFillColor !== 'rgba(0, 0, 0, 0)' && style.webkitTextFillColor !== 'transparent';
            looks.push(`${text}: ${isClear && style.textShadow === 'none' ? '元のまま' : !isClear && style.textShadow !== 'none' ? '影' : `${style.webkitTextFillColor} ${style.textShadow}`}`);
        }
        return looks;
    });
const moving = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as LookPage).moving());
const styleOf = (page: Page, selector: string, name: string, pseudo?: string): Promise<string> =>
    page.evaluate(([selector, name, pseudo]) => (window as unknown as LookPage).styleOf(selector as string, name as string, pseudo), [selector, name, pseudo] as const);
const addStyle = (page: Page, css: string): Promise<unknown> => page.addStyleTag({ content: css });

const COLORS = ['added', 'removed', 'changed', 'moved', 'ins-bg', 'del-bg', 'veil', 'blur', 'fade'];

test.describe('色の変数', () => {
    test('ライトとダークの既定があり、色は 2 つで違う', async ({ page }) => {
        const read = (theme: 'light' | 'dark'): Promise<string[]> =>
            page.evaluate(
                ([theme, before, after, names]) => {
                    const target = window as unknown as LookPage;
                    target.lab.draw(after as string, { theme: theme as 'light' | 'dark', diffFrom: before as string });
                    const probe = document.createElement('i');
                    document.querySelector('#host')?.append(probe);
                    return (names as string[]).map((name) => {
                        if (name === 'blur' || name === 'fade') return target.styleOf('#host', `--markdag-diff-${name}`).trim();
                        probe.style.color = `var(--markdag-diff-${name}, red)`;
                        return getComputedStyle(probe).color;
                    });
                },
                [theme, BEFORE, AFTER, COLORS] as const,
            );
        const [light, dark] = [await read('light'), await read('dark')];
        expect(light.slice(7)).toEqual(['1px', '0.55']);
        expect(dark.slice(7)).toEqual(['1px', '0.55']);
        for (const [index, name] of COLORS.slice(0, 7).entries()) {
            expect(light[index], name).not.toBe('rgb(255, 0, 0)');
            expect(dark[index], name).not.toBe(light[index]);
        }
    });

    for (const theme of ['light', 'dark'] as const) {
        test(`上書きが、図のどの印にも効く (${theme})`, async ({ page }) => {
            const own = theme === 'dark' ? '.app .markdag.markdag-dark' : '.app .markdag';
            await addStyle(
                page,
                `${own} { --markdag-diff-added: rgb(1, 1, 1); --markdag-diff-removed: rgb(2, 2, 2); --markdag-diff-changed: rgb(3, 3, 3); --markdag-diff-moved: rgb(4, 4, 4);
                --markdag-diff-ins-bg: rgb(5, 5, 5); --markdag-diff-del-bg: rgb(6, 6, 6); --markdag-diff-veil: rgb(7, 7, 7); --markdag-diff-blur: 3px; --markdag-diff-fade: 0.25; }`,
            );
            await page.evaluate(() => (document.documentElement.className = 'app'));
            await draw(page, BEFORE, AFTER, { theme });
            const found = await page.evaluate(() => {
                const { styleOf, nodeOf } = window as unknown as LookPage;
                const fold = document.querySelector('.mdag-diff-chip');
                nodeOf('変わらない').id = 'same';
                nodeOf('後の 見出し です').id = 'changed';
                return {
                    ins: styleOf('.mdag-diff-ins', 'background-color'),
                    del: [styleOf('.mdag-diff-del', 'color'), styleOf('.mdag-diff-del', 'background-color')],
                    added: styleOf('.mdag-nodes > [data-diff="added"] .mdag-box', 'outline-color'),
                    gone: styleOf('.mdag-diff-ghost[data-diff="removed"] .mdag-box', 'outline-color'),
                    moved: styleOf('.mdag-diff-ghost[data-diff="moved"] .mdag-box', 'outline-color'),
                    copy: styleOf('.mdag-diff-copy .mdag-box', 'outline-color'),
                    lines: ['flow', 'relation', 'move'].map((role) => styleOf(`path.mdag-diff-line[data-line="${role}"]`, 'stroke')),
                    heads: ['added', 'removed'].map((mark) => styleOf(`.mdag-diff-lines .mdag-arrow[data-diff="${mark}"] path`, 'fill')),
                    veil: styleOf('#changed .mdag-content', 'text-shadow'),
                    same: [styleOf('#same .mdag-box', 'filter'), styleOf('#same .mdag-box', 'opacity')],
                    edge: styleOf('.mdag-edge:not([data-diff])', 'opacity'),
                    radius: document.querySelector('.mdag-diff-blur feGaussianBlur')?.getAttribute('stdDeviation'),
                    chips: fold === null,
                };
            });
            expect(found).toEqual({
                ins: 'rgb(5, 5, 5)',
                del: ['rgb(2, 2, 2)', 'rgb(6, 6, 6)'],
                added: 'rgb(1, 1, 1)',
                gone: 'rgb(2, 2, 2)',
                moved: 'rgb(4, 4, 4)',
                copy: 'rgb(4, 4, 4)',
                lines: ['rgb(1, 1, 1)', 'rgb(2, 2, 2)', 'rgb(4, 4, 4)'],
                heads: ['rgb(1, 1, 1)', 'rgb(2, 2, 2)'],
                veil: 'rgb(7, 7, 7) 0px 0px 3px',
                same: ['blur(3px)', '0.25'],
                edge: '0.25',
                radius: '3',
                chips: true,
            });
        });
    }

    test('変わったことだけを示す短い文字は changed の色', async ({ page }) => {
        await addStyle(page, '.app .markdag { --markdag-diff-changed: rgb(3, 3, 3); }');
        await page.evaluate(() => (document.documentElement.className = 'app'));
        await draw(page, doc('- 甲 $a\n'), doc('- 甲 $b\n'));
        expect(await styleOf(page, '.mdag-diff-chip[data-diff-chip="ref-id"]', 'color')).toBe('rgb(3, 3, 3)');
    });
});

test.describe('ぼかしと薄さ', () => {
    test('変わっていないノード・線・下線・丸をぼかして薄くし、変わったものは元の濃さのまま', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(() => {
            const { idOf } = window as unknown as LookPage;
            const look = (element: Element | null | undefined): string => {
                if (!element) return 'ない';
                const { filter, opacity } = getComputedStyle(element);
                return `${filter === 'none' ? 'くっきり' : filter.startsWith('url(') ? 'ぼかす(線)' : filter} ${opacity}`;
            };
            const box = (name: string): Element | null => document.querySelector(`.mdag-node[data-id="${idOf(name)}"] .mdag-box`);
            const underline = (name: string): Element | null => document.querySelector(`.mdag-underline[data-id="${idOf(name)}"]`);
            const fold = (name: string): Element | null => document.querySelector(`.mdag-fold[data-id="${idOf(name)}"]`);
            const edge = (from: string, to: string): Element | undefined => [...document.querySelectorAll<SVGElement>('.mdag-edge')].find(({ dataset }) => dataset.key?.endsWith(`:${idOf(from)}>${idOf(to)}`));
            return {
                same: look(box('変わらない')),
                changed: ['後の 見出し です', '節目に する', '組に 入る', '札'].map((name) => look(box(name))),
                moved: look(box('動く 項目')),
                added: look(box('足す')),
                underlines: ['変わらない', '後の 見出し です', '動く 項目', '足す'].map((name) => look(underline(name))),
                folds: ['変わらない', '受け手'].map((name) => look(fold(name))),
                edges: [look(edge('変わらない', '子')), look(edge('変わらない', '受け手')), look(edge('変わらない', '足す'))],
                ghost: look(document.querySelector('.mdag-diff-ghost[data-diff="moved"]')),
            };
        });
        expect(found).toEqual({
            same: 'blur(1px) 0.55',
            changed: Array.from({ length: 4 }, () => 'くっきり 1'),
            moved: 'くっきり 1',
            added: 'くっきり 1',
            underlines: ['ぼかす(線) 0.55', 'くっきり 1', 'くっきり 1', 'くっきり 1'],
            folds: ['ぼかす(線) 0.55', 'ぼかす(線) 0.55'],
            edges: ['ぼかす(線) 0.55', 'ぼかす(線) 0.55', 'くっきり 1'],
            ghost: 'くっきり 1',
        });
    });

    test('変わったノードの中は、印のない文字だけを影で描く', async ({ page }) => {
        await draw(
            page,
            '# 計画\n\n- 前の [リンク](https://example.com/) と `符号` ==強調== です\n    > 前の 詳細\n- 絵 :tada: 前\n',
            '# 計画\n\n- 後の [リンク](https://example.com/) と `符号` ==強調== です\n    > 後の 詳細\n- 絵 :tada: 後\n',
        );
        const found = await textLooks(page);
        for (const [text, look] of [['前', '元のまま'], ['後', '元のまま'], ['リンク', '影'], ['符号', '影'], ['強調', '影'], ['です', '影']]) {
            expect(found.filter((line) => line.startsWith(`${text}: `)).every((line) => line === `${text}: ${look}`), `${text} / ${found.join(' | ')}`).toBe(true);
            expect(found.some((line) => line.startsWith(`${text}: `)), `${text} / ${found.join(' | ')}`).toBe(true);
        }
    });

    test('印を付けない変更 (太字の付け方、リンク先) の文字は、ぼかさない。変わっていない側の詳細や見出しはぼかす', async ({ page }) => {
        const name = (text: string): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- ${text}\n    > 詳細 の 文\n`;
        await draw(page, name('**設計** と [先](a) 後 ~~線~~'), name('*設計* と [先](b) 後 ~~線~~'), { details: 'always' });
        expect(await textLooks(page)).toEqual(['設計: 元のまま', 'と: 元のまま', '先: 元のまま', '後: 元のまま', '線: 元のまま', '詳細 の 文: 影']);
        expect(await page.evaluate(() => {
            const probe = document.querySelector('.mdag-nodes [data-diff="changed"] .mdag-content :is(s, del)') as Element;
            const { textDecorationColor, color } = getComputedStyle(probe);
            return textDecorationColor === color;
        })).toBe(true);
        const details = (text: string): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- 名前\n    > ${text}\n`;
        await draw(page, details('**詳細** の 文'), details('*詳細* の 文'), { details: 'always' });
        expect(await textLooks(page)).toEqual(['名前: 影', '詳細: 元のまま', 'の 文: 元のまま']);
    });

    test('段落の切れ目だけが変わって丸ごと枠で囲む見出しも、中の文字はぼかさない。詳細はぼかす', async ({ page }) => {
        const doc = (gap: string): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- 名前\n\n    あ い。${gap}う え\n\n    > 詳細 の 文\n`;
        await draw(page, doc(''), doc('\n\n    '), { details: 'always' });
        expect(await page.locator('.mdag-nodes [data-diff="changed"] .mdag-content.mdag-diff-whole').count()).toBe(1);
        expect(await textLooks(page)).toEqual(['名前: 元のまま', 'あ い。: 元のまま', 'う え: 元のまま', '詳細 の 文: 影']);
    });

    test('ぼかさずに残した文字も、既読にすると差分なしで描いた図と同じ DOM に戻る', async ({ page }) => {
        const doc = (text: string): string => `---\nmarkdag: {}\n---\n\n# 計画\n\n- ${text}\n    > 詳細 の 文\n- [ ] 絵 :tada: ${text}\n`;
        const [cleared, plain] = await page.evaluate(
            async ([before, after]) => {
                const { lab } = window as unknown as LookPage;
                const html = (): string[] => [...document.querySelectorAll('.mdag-nodes .mdag-content')].map((content) => content.outerHTML + content.childNodes.length);
                const diagram = lab.draw(after as string, { details: 'always', diffFrom: before });
                await diagram.clearDiff(0);
                const cleared = html();
                lab.draw(after as string, { details: 'always' });
                return [cleared, html()];
            },
            [doc('前 **設計** と [先](a) 後'), doc('前 *設計* と [先](b) 後')] as const,
        );
        expect(cleared).toEqual(plain);
    });

    test('薄く表示するタスクは、変わっていなければぼかしだけ、変わっていれば元の濃さ', async ({ page }) => {
        await draw(page);
        const look = (name: string): Promise<string[]> =>
            page.evaluate((name) => {
                const node = (window as unknown as LookPage).nodeOf(name);
                const box = node.querySelector('.mdag-box') as Element;
                const underline = document.querySelector(`.mdag-underline[data-id="${node.dataset.id}"]`) as Element;
                return [getComputedStyle(box).filter, getComputedStyle(box).opacity, getComputedStyle(box).color, getComputedStyle(underline).opacity];
            }, name);
        const plain = await styleOf(page, '#host', 'color');
        const [filter, opacity, color, underline] = await look('済んだ タスク');
        expect([filter, opacity, underline]).toEqual(['blur(1px)', '1', '0.3']);
        expect(color).not.toBe(plain);
        expect(await look('済んだ 後の タスク')).toEqual(['none', '1', plain, '1']);
        expect(await look('進める タスク')).toEqual(['none', '1', plain, '1']);
        await page.evaluate(() => (window as unknown as LookPage).diagram.clearDiff(0));
        const [, , after] = await look('済んだ 後の タスク');
        expect(after).toBe(color);
    });

    test('新しくできたグループの枠はぼかさず、前からある枠はぼかす', async ({ page }) => {
        const head = '---\nmarkdag:\n    groups:\n        old: { label: 前から, boundary: true }\n        fresh: { label: 新しい, boundary: true }\n---\n\n# 計画\n\n';
        await draw(page, `${head}- 甲 %old\n- 乙\n`, `${head}- 甲 %old\n- 乙 %fresh\n`);
        const found = await page.evaluate(() => [...document.querySelectorAll<SVGElement>('.mdag-frame, .mdag-frame-label')].map((part) => `${part.dataset.group} ${getComputedStyle(part).opacity}`));
        expect(found.sort()).toEqual(['fresh 1', 'fresh 1', 'old 0.55', 'old 0.55']);
    });

    test('平らな線と下線も、ぼかしで消えたり切れたりしない', async ({ page }) => {
        await draw(page, '# 計画\n\n- 甲\n    - 子\n- 前\n', '# 計画\n\n- 甲\n    - 子\n- 後\n');
        await addStyle(page, '.mdag-node, .mdag-diff-pulses, .mdag-controls, .mdag-diff-line { visibility: hidden !important; } .mdag-fold { visibility: hidden !important; }');
        const row = await page.evaluate(() => {
            const { idOf } = window as unknown as LookPage;
            const { left, right, top } = (document.querySelector(`.mdag-underline[data-id="${idOf('子')}"]`) as Element).getBoundingClientRect();
            return { left, right, top };
        });
        const inks = await inksOf(page, { x: row.left, y: row.top - 4, width: row.right - row.left, height: 8 }, 6);
        for (const ink of inks) expect(ink, inks.join()).toBeGreaterThan(20);
    });

    test('変わったノードの印のない文字が、ぼけた影として画面に出る。隠しておいた置き場所を見せたときも、線と文字が出る', async ({ page }) => {
        const inks = (): Promise<number[][]> =>
            Promise.all([
                page.evaluate(() => {
                    const { nodeOf } = window as unknown as LookPage;
                    const range = document.createRange();
                    const text = [...(nodeOf('長い 見出しの 新').querySelector('.mdag-content') as Element).childNodes].find((node) => node.textContent?.includes('見出し')) as Text;
                    range.setStart(text, 0);
                    range.setEnd(text, 5);
                    const { x, y, width, height } = range.getBoundingClientRect();
                    return { x, y, width, height };
                }),
                page.evaluate(() => {
                    const { idOf } = window as unknown as LookPage;
                    const { left, right, top } = (document.querySelector(`.mdag-underline[data-id="${idOf('甲')}"]`) as Element).getBoundingClientRect();
                    return { x: left, y: top - 4, width: right - left, height: 8 };
                }),
            ]).then(async ([text, line]) => [await inksOf(page, text, 3), await inksOf(page, line, 3)]);
        await draw(page, '# 計画\n\n- 甲\n- 長い 見出しの 古\n', '# 計画\n\n- 甲\n- 長い 見出しの 新\n');
        await addStyle(page, '.mdag-fold, .mdag-diff-line, .mdag-edge-casing { visibility: hidden !important; }');
        for (const ink of (await inks()).flat()) expect(ink).toBeGreaterThan(20);
        await page.evaluate(async () => {
            const host = document.querySelector<HTMLElement>('#host') as HTMLElement;
            host.style.display = 'none';
            await (window as unknown as LookPage).painted();
            host.style.display = '';
            await (window as unknown as LookPage).lab.sleep(100);
        });
        for (const ink of (await inks()).flat()) expect(ink).toBeGreaterThan(20);
    });
});

// 画面の絵の一部。WebKit は範囲を渡して撮ると、合成の層で動いているものを動く前の濃さで描くので、全体を撮ってから切り抜く
async function shotOf(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<string> {
    const image = (await page.screenshot({ animations: 'allow' })).toString('base64');
    return page.evaluate(
        async ([image, { x, y, width, height }]) => {
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const scale = drawn.width / innerWidth;
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [Math.round(width * scale), Math.round(height * scale)];
            (canvas.getContext('2d') as CanvasRenderingContext2D).drawImage(drawn, -Math.round(x * scale), -Math.round(y * scale));
            return canvas.toDataURL('image/png').split(',')[1] as string;
        },
        [image, clip] as const,
    );
}

// 2 枚の絵の、違って見える所。空なら同じ。
// reach は、位置のずれとみなす画素の数。1 なら、相手の絵の 1 画素以内の色の範囲に収まる所は同じとみなす (残った枠や地の色は、近くに同じ色がないので残る)
async function gapsOf(page: Page, before: Buffer, after: Buffer, reach = 0): Promise<string[]> {
    const images = [before, after].map((shot) => shot.toString('base64'));
    return page.evaluate(
        async ([images, reach]) => {
            const [a, b] = await Promise.all(
                images.map(async (image) => {
                    const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
                    const canvas = document.createElement('canvas');
                    [canvas.width, canvas.height] = [drawn.width, drawn.height];
                    const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
                    pen.drawImage(drawn, 0, 0);
                    return pen.getImageData(0, 0, drawn.width, drawn.height);
                }),
            );
            if (!a || !b) return ['読めない'];
            // at の色が、相手の絵の近くの色の範囲から外れている大きさ
            const outside = (one: ImageData, other: ImageData, x: number, y: number, channel: number): number => {
                const value = one.data[(y * one.width + x) * 4 + channel] ?? 0;
                let [low, high] = [255, 0];
                for (let dy = -reach; dy <= reach; dy += 1)
                    for (let dx = -reach; dx <= reach; dx += 1) {
                        const near = other.data[(Math.min(other.height - 1, Math.max(0, y + dy)) * other.width + Math.min(other.width - 1, Math.max(0, x + dx))) * 4 + channel] ?? 0;
                        [low, high] = [Math.min(low, near), Math.max(high, near)];
                    }
                return Math.max(0, low - value, value - high);
            };
            // 字の位置の 1px 未満のずれは縁の画素だけが変わるので、6px 四方の平均で比べる
            const size = 6;
            const found: string[] = [];
            for (let top = 0; top + size <= a.height; top += size)
                for (let left = 0; left + size <= a.width; left += size) {
                    let sum = 0;
                    for (let y = top; y < top + size; y += 1)
                        for (let x = left; x < left + size; x += 1) for (let channel = 0; channel < 3; channel += 1) sum += Math.max(outside(a, b, x, y, channel), outside(b, a, x, y, channel));
                    const mean = sum / (size * size * 3);
                    if (mean > 15) found.push(`${left},${top}: ${Math.round(mean)}`);
                }
            return found;
        },
        [images, reach] as const,
    );
}

// 線の通り道の上の画素。等しい間隔で count か所の [赤, 緑, 青]
async function alongPath(page: Page, selector: string, count: number): Promise<Array<[number, number, number]>> {
    const image = (await page.screenshot({ animations: 'allow' })).toString('base64');
    return page.evaluate(
        async ([image, selector, count]) => {
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [drawn.width, drawn.height];
            const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
            pen.drawImage(drawn, 0, 0);
            const path = document.querySelector<SVGPathElement>(selector as string);
            if (!path) throw new Error(`${selector} がない`);
            const [length, matrix, scale] = [path.getTotalLength(), path.getScreenCTM() as DOMMatrix, drawn.width / innerWidth];
            // 端は、印や矢じりが重なるので避ける
            return Array.from({ length: count as number }, (_, index) => {
                const { x, y } = path.getPointAtLength(length * (0.15 + (0.7 * index) / (count as number))).matrixTransform(matrix);
                const [r, g, b] = pen.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
                return [r ?? 0, g ?? 0, b ?? 0] as [number, number, number];
            });
        },
        [image, selector, count] as const,
    );
}

// 範囲を左から count 個に分けた、それぞれの中で一番濃い画素の、地の色からの離れ具合
async function inksOf(page: Page, clip: { x: number; y: number; width: number; height: number }, count: number): Promise<number[]> {
    const image = await shotOf(page, clip);
    return page.evaluate(
        async ([image, count]) => {
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [drawn.width, drawn.height];
            const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
            pen.drawImage(drawn, 0, 0);
            const step = drawn.width / (count as number);
            return Array.from({ length: count as number }, (_, index) => {
                const { data } = pen.getImageData(Math.floor(index * step), 0, Math.max(1, Math.floor(step)), drawn.height);
                let most = 0;
                for (let at = 0; at < data.length; at += 4) most = Math.max(most, 255 - Math.min(data[at] ?? 255, data[at + 1] ?? 255, data[at + 2] ?? 255));
                return most;
            });
        },
        [image, count] as const,
    );
}

// 範囲の画素のうち、color に近いものの割合
async function shareOf(page: Page, selector: string, color: [number, number, number], near = 40): Promise<number> {
    const clip = await page.evaluate((selector) => {
        const { x, y, width, height } = (document.querySelector(selector) as Element).getBoundingClientRect();
        return { x, y, width, height };
    }, selector);
    const image = await shotOf(page, clip);
    return page.evaluate(
        async ([image, color, near]) => {
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [drawn.width, drawn.height];
            const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
            pen.drawImage(drawn, 0, 0);
            const { data } = pen.getImageData(0, 0, drawn.width, drawn.height);
            let count = 0;
            for (let at = 0; at < data.length; at += 4) if (Math.hypot(...(color as number[]).map((value, channel) => value - (data[at + channel] ?? 0))) < (near as number)) count += 1;
            return count / (data.length / 4);
        },
        [image, color, near] as const,
    );
}

test.describe('印が文字の縁取りに隠れない', () => {
    const own = (page: Page): Promise<unknown> =>
        addStyle(page, '.app .markdag { --markdag-diff-ins-bg: rgb(0, 255, 0); --markdag-diff-removed: rgb(255, 0, 0); --markdag-diff-del-bg: rgb(255, 255, 0); } .app .mdag-diff-pulses { display: none !important; } .app * { animation: none !important; }');

    test('増えた文字の背景と、消えた文字の取り消し線が、文字の周りでも見える', async ({ page }) => {
        await own(page);
        await page.evaluate(() => (document.documentElement.className = 'app'));
        await draw(page, '# 計画\n\n- 同じ 見出し 古古古古\n', '# 計画\n\n- 同じ 見出し 新新新新\n');
        // 選択や検索に譲っている間は、変わったノードの文字の縁取りが戻る
        for (const yielding of [false, true]) {
            await page.evaluate((yielding) => document.querySelector('#host')?.toggleAttribute('data-diff-yield', yielding), yielding);
            expect(await shareOf(page, '.mdag-diff-ins', [0, 255, 0]), `譲る ${yielding}`).toBeGreaterThan(0.45);
            // 線は字より細いので、字の色と同じ画素が、横に続いているかを見る
            const clip = await page.evaluate(() => {
                const { x, y, width, height } = (document.querySelector('.mdag-diff-del') as Element).getBoundingClientRect();
                return { x, y, width, height };
            });
            expect(await longestRow(page, clip, [255, 0, 0]), `譲る ${yielding}`).toBeGreaterThan(0.95);
        }
    });

    test('消えたノードの残像の取り消し線が見える', async ({ page }) => {
        await own(page);
        await page.evaluate(() => (document.documentElement.className = 'app'));
        await draw(page, '# 計画\n\n- 消える項目\n- 残る\n', '# 計画\n\n- 残る\n');
        const clip = await page.evaluate(() => {
            const { x, y, width, height } = (document.querySelector('.mdag-diff-ghost .mdag-content') as Element).getBoundingClientRect();
            return { x, y, width, height };
        });
        expect(await longestRow(page, clip, [255, 0, 0])).toBeGreaterThan(0.95);
    });
});

// 横 1 行の画素のうち、color に近いものの割合の最大
async function longestRow(page: Page, clip: { x: number; y: number; width: number; height: number }, color: [number, number, number]): Promise<number> {
    const image = await shotOf(page, clip);
    return page.evaluate(
        async ([image, color]) => {
            const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
            const canvas = document.createElement('canvas');
            [canvas.width, canvas.height] = [drawn.width, drawn.height];
            const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
            pen.drawImage(drawn, 0, 0);
            let most = 0;
            for (let row = 0; row < drawn.height; row += 1) {
                const { data } = pen.getImageData(0, row, drawn.width, 1);
                let count = 0;
                for (let at = 0; at < data.length; at += 4) if (Math.hypot(...(color as number[]).map((value, channel) => value - (data[at + channel] ?? 0))) < 110) count += 1;
                most = Math.max(most, count / drawn.width);
            }
            return most;
        },
        [image, color] as const,
    );
}

test('束ねた数の字は、流れる破線の上に描き直す。枝を開くか、譲るか、既読にすると、描き直した字は消える', async ({ page }) => {
    const body = '- 箱\n    - 甲 $a\n    - 乙 $b\n- 一\n- 二\n- 三\n- 先 $c\n';
    await draw(page, doc(body), doc(body, '$a --> $c', '$b --> $c'));
    const counts = (selector: string): Promise<string[]> =>
        page.evaluate((selector) => [...document.querySelectorAll<SVGTextElement>(selector)].filter((text) => text.textContent && getComputedStyle(text).display !== 'none').map((text) => `${text.textContent} ${text.getAttribute('x')},${text.getAttribute('y')} ${getComputedStyle(text).fill} ${getComputedStyle(text).font}`), selector);
    expect(await counts('.mdag-diff-count')).toEqual([]);
    await page.evaluate(() => {
        const { diagram, idOf } = window as unknown as LookPage;
        diagram.view.setFolded([idOf('箱')]);
    });
    const shown = await counts('.mdag-edge-badge');
    expect(shown).toHaveLength(1);
    expect(await counts('.mdag-diff-count')).toEqual(shown);
    expect(await page.evaluate(() => (document.querySelector('.mdag-diff-flowing') as Element).compareDocumentPosition(document.querySelector('.mdag-diff-count') as Element) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    await page.evaluate(() => document.querySelector('#host')?.setAttribute('data-diff-yield', ''));
    expect(await counts('.mdag-diff-count')).toEqual([]);
    await page.evaluate(() => document.querySelector('#host')?.removeAttribute('data-diff-yield'));
    await page.evaluate(() => (window as unknown as LookPage).diagram.view.setFolded([]));
    expect(await counts('.mdag-diff-count')).toEqual([]);
});

test.describe('動き', () => {
    test('変化の種類ごとに動き、動かすのは透け具合と transform だけで、SVG の中は動かさない', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(() => {
            const wrong: string[] = [];
            const names = new Set<string>();
            for (const animation of document.getAnimations()) {
                const { target, pseudoElement } = animation.effect as KeyframeEffect;
                const where = `${target?.getAttribute('class')}${pseudoElement ?? ''}`;
                names.add(where.split(' ').find((name) => name.startsWith('mdag-diff-')) ?? where.split(' ')[0] ?? '');
                const properties = (animation.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame));
                for (const property of properties) if (!['offset', 'computedOffset', 'easing', 'composite', 'opacity', 'transform'].includes(property)) wrong.push(`${where} の ${property}`);
                if (target instanceof SVGElement && target.ownerSVGElement !== null) wrong.push(`${where} は SVG の中`);
            }
            return { wrong, names: [...names].sort() };
        });
        expect(found.wrong).toEqual([]);
        expect(found.names).toEqual(
            ['mdag-box', 'mdag-content::before', 'mdag-diff-blink', 'mdag-diff-copy', 'mdag-diff-frame', 'mdag-diff-gone', 'mdag-diff-del', 'mdag-diff-glow', 'mdag-diff-new', 'mdag-diff-pulse', 'mdag-diff-tint'].sort(),
        );
    });

    test('増えた文字と足したノードの上に、濃くなったり薄くなったりする色を重ねる。場所は文字の行ごと', async ({ page }) => {
        const long = '長い 文字を 折り返すまで 続けて 書いた 見出しの 文字 '.repeat(3).trim();
        const next = long.replaceAll('続けて', '止めずに 何度も 何度も 足して いって');
        await addStyle(page, '.markdag { --markdag-max-width: 240px !important; }');
        await draw(page, `# 計画\n\n- 前の 文 と\n- ${long}\n    > \`\`\`js\n    > a\n    > \`\`\`\n`, `# 計画\n\n- 後の 文 と\n- ${next}\n    > \`\`\`js\n    > a\n    > b\n    > \`\`\`\n- 足す\n`);
        const check = (): Promise<{ missing: string[]; extra: number; rows: number; kinds: string[] }> =>
            page.evaluate(() => {
                const drawn = [...document.querySelectorAll<HTMLElement>('.mdag-diff-pulses [data-pulse]')].filter((mark) => mark.getClientRects().length > 0).map((mark) => ({ kind: mark.dataset.pulse ?? '', rect: mark.getBoundingClientRect() }));
                const want = [
                    ...[...document.querySelectorAll('.mdag-nodes .mdag-diff-ins')].flatMap((mark) => [...mark.getClientRects()].filter(({ width }) => width > 0).map((rect) => ({ kind: 'text', rect }))),
                    ...[...document.querySelectorAll('.mdag-nodes > [data-diff="added"] .mdag-box')].map((box) => ({ kind: 'node', rect: box.getBoundingClientRect() })),
                ];
                const near = (a: DOMRect, b: DOMRect): boolean => [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].every((gap) => Math.abs(gap) < 0.6);
                const missing = want.filter(({ kind, rect }) => !drawn.some((mark) => mark.kind === kind && near(mark.rect, rect))).map(({ kind, rect }) => `${kind} ${rect.x},${rect.y} ${rect.width}x${rect.height}`);
                return { missing, extra: drawn.length - want.length, rows: want.filter(({ kind }) => kind === 'text').length, kinds: [...new Set(drawn.map(({ kind }) => kind))].sort() };
            });
        const first = await check();
        expect(first).toMatchObject({ missing: [], extra: 0, kinds: ['node', 'text'] });
        expect(first.rows).toBeGreaterThan(4);
        // 倍率と、祖先の拡大が変わっても同じ所に重なる
        await page.evaluate(async () => {
            const { diagram, painted } = window as unknown as LookPage;
            diagram.view.setTransform({ x: 30, y: 200, k: 1.7 });
            (document.querySelector('#host') as HTMLElement).style.transform = 'scale(0.6)';
            await painted();
            diagram.view.setFolded([1]);
            diagram.view.expandAll();
            await painted();
        });
        expect(await check()).toMatchObject({ missing: [], extra: 0, rows: first.rows });
        // 枝を閉じたら、隠れたものの分は残らない
        await page.evaluate(() => (window as unknown as LookPage).diagram.view.setFolded([1]));
        expect(await page.evaluate(() => document.querySelectorAll('.mdag-diff-pulses [data-pulse]').length)).toBe(0);
    });

    test('ノードと丸は、差分を出している間だけ 1 枚ずつの層にまとめる。動きを減らす設定ではまとめない', async ({ page }) => {
        const read = (): Promise<string[]> => page.evaluate(() => ['.mdag-nodes', '.mdag-controls'].map((selector) => getComputedStyle(document.querySelector(selector) as Element).willChange));
        await draw(page);
        expect(await read()).toEqual(['opacity', 'opacity']);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(await read()).toEqual(['auto', 'auto']);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(() => (window as unknown as LookPage).diagram.clearDiff(0));
        expect(await read()).toEqual(['auto', 'auto']);
    });

    test('親の倍率が 0 の間に飾りを付け直しても、親を戻すと、重ねた色が同じ所に残っている', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(async () => {
            const { diagram, painted } = window as unknown as LookPage;
            const host = document.querySelector('#host') as HTMLElement;
            const places = (): string[] => [...document.querySelectorAll('.mdag-diff-pulses [data-pulse]')].map((mark) => mark.getAttribute('style') ?? '');
            const before = places();
            host.style.transform = 'scale(0)';
            diagram.view.refreshDecorations();
            await painted();
            host.style.transform = '';
            await painted();
            return { before, after: places() };
        });
        expect(found.before.length).toBeGreaterThan(0);
        expect(found.after).toEqual(found.before);
    });

    test('配置が動いている間は重ねた色を隠し、止まったら新しい場所に出す', async ({ page }) => {
        await draw(page, BEFORE, AFTER, { animate: true });
        const shown = (): Promise<boolean> => page.evaluate(() => (document.querySelector('.mdag-diff-pulses [data-pulse]')?.getClientRects().length ?? 0) > 0);
        await expect.poll(shown).toBe(true);
        await page.evaluate(() => {
            const { diagram, idOf } = window as unknown as LookPage;
            diagram.view.setFolded([idOf('変わらない')]);
        });
        expect(await shown()).toBe(false);
        await expect.poll(shown).toBe(true);
    });

    test('1.6 秒の動きは、あとから出たものも同じ位相で、消えたものは半周期ずれる', async ({ page }) => {
        await draw(page);
        await page.evaluate(async () => {
            const { diagram, lab, painted, idOf } = window as unknown as LookPage;
            await lab.sleep(230);
            diagram.view.setFolded([idOf('後の 見出し です'), idOf('受け手')]);
            await lab.sleep(170);
            diagram.view.expandAll();
            await painted();
            await painted();
        });
        const phases = await page.evaluate(() => {
            const byName = new Map<string, Set<number>>();
            const now = Number(document.timeline.currentTime);
            for (const animation of document.getAnimations()) {
                const { target } = animation.effect as KeyframeEffect;
                const { duration, delay } = animation.effect?.getTiming() ?? {};
                if (duration !== 1600) continue;
                const at = (now - Number(animation.startTime) - Number(delay)) % 1600;
                const name = target?.getAttribute('class')?.split(' ')[0] ?? '';
                byName.set(name, (byName.get(name) ?? new Set()).add(Math.round(at - (now % 1600) + 3200) % 1600));
            }
            return Object.fromEntries([...byName].map(([name, found]) => [name, [...found]]));
        });
        expect(phases).toMatchObject({ 'mdag-diff-tint': [0], 'mdag-diff-new': [0], 'mdag-diff-del': [800], 'mdag-diff-blink': [800], 'mdag-diff-gone': [800], 'mdag-box': [800] });
    });

    test('流れる破線は 7 枚の絵を順に見せ、どの時刻でも見えるのは 1 枚で、線の向きに進む', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(async () => {
            const { painted } = window as unknown as LookPage;
            const frames = [...document.querySelectorAll<HTMLElement>('.mdag-diff-frame')];
            const animations = frames.map((frame) => frame.getAnimations()[0] as Animation);
            const seen: number[][] = [];
            for (let step = 0; step < 14; step += 1) {
                for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = 4000 + (step + 0.5) * (400 / 7);
                }
                await painted();
                seen.push(frames.flatMap((frame, index) => (getComputedStyle(frame).opacity === '1' ? [index] : getComputedStyle(frame).opacity === '0' ? [] : [-1])));
            }
            const offsets = frames.map((frame) => Number.parseFloat(getComputedStyle(frame.querySelector('use, path') as Element).strokeDashoffset));
            return { seen, offsets };
        });
        expect(found.seen).toEqual(Array.from({ length: 14 }, (_, step) => [step % 7]));
        expect(found.offsets).toEqual([0, -2, -4, -6, -8, -10, -12].map((offset) => (offset === 0 ? 0 : offset)));
    });

    test('印と動きは箱の大きさと配置に効かない: どの時刻に測っても同じ', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(async () => {
            const { diagram, boxes, painted } = window as unknown as LookPage;
            const seen: string[] = [];
            for (const at of [0, 200, 400, 600, 800, 1000, 1200, 1400]) {
                for (const animation of document.getAnimations()) {
                    animation.pause();
                    animation.currentTime = at + 1600;
                }
                diagram.view.refreshDecorations();
                await painted();
                seen.push(JSON.stringify(boxes()));
            }
            return seen;
        });
        expect(new Set(found).size).toBe(1);
        // はみ出しに数えられて、箱の大きさと食い違うこともない。Firefox は「↪」の字の高さだけで 1px はみ出すので、残像は、同じ字のノードと比べる
        const overflowOf = (line: string): number[] => {
            const [, width, height, inner, tall] = (/ (\d+)x(\d+) (\d+)x(\d+) translate/.exec(line) ?? []).map(Number);
            return [(inner as number) - (width as number), (tall as number) - (height as number)];
        };
        const lines = JSON.parse(found[0] as string) as string[];
        expect(lines.filter((line) => line.startsWith('↪'))).toHaveLength(1);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await draw(page);
        expect(await page.evaluate(() => JSON.stringify((window as unknown as LookPage).boxes()))).toBe(found[0]);
        const plain = await page.evaluate((source) => {
            const { lab, boxes } = window as unknown as LookPage;
            lab.draw(source);
            return boxes();
        }, doc('- ↪ 動く 項目\n'));
        const arrow = overflowOf(plain.find((line) => line.startsWith('↪')) ?? '');
        for (const line of lines) expect(overflowOf(line), line).toEqual(line.startsWith('↪') ? arrow : [0, 0]);
    });

    // ふくらんだ分は、箱のはみ出しに数えられないように切り取られる。切り取る所が字に掛かると、◆ が欠けるか消える
    test('付けたマイルストーンの ◆ は、差分のない図と同じ大きさから、欠けずに 1.28 倍までふくらむ', async ({ page }) => {
        await addStyle(page, '#host { --markdag-accent: rgb(255, 0, 255); }');
        // ◆ の色の画素の数
        const areaAt = async (time: number): Promise<number> => {
            const clip = await page.evaluate(async (time) => {
                const { diagram, painted, idOf } = window as unknown as LookPage;
                diagram.view.setTransform({ x: 40, y: 300, k: 2 });
                for (const animation of document.getAnimations()) {
                    animation.pause();
                    animation.currentTime = time;
                }
                await painted();
                const { x, y, width, height } = (document.querySelector(`.mdag-node[data-id="${idOf('節目')}"]`) as Element).getBoundingClientRect();
                return { x: x - 10, y: y - 10, width: width + 20, height: height + 20 };
            }, time);
            const shot = await shotOf(page, clip);
            return page.evaluate(async (shot) => {
                const drawn = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
                const pen = Object.assign(document.createElement('canvas'), { width: drawn.width, height: drawn.height }).getContext('2d') as CanvasRenderingContext2D;
                pen.drawImage(drawn, 0, 0);
                const { data } = pen.getImageData(0, 0, drawn.width, drawn.height);
                let count = 0;
                for (let at = 0; at < data.length; at += 4) if ((data[at] as number) - (data[at + 1] as number) > 128) count += 1;
                return count;
            }, shot);
        };
        await draw(page, doc('- 節目\n- 後\n'), doc('- **節目**\n- 後\n'));
        const [rest, peak] = [await areaAt(0), await areaAt(800)];
        await draw(page, doc('- **節目**\n- 後\n'), doc('- **節目**\n- 後\n'));
        const plain = await areaAt(0);
        expect(plain).toBeGreaterThan(200);
        // 縁の画素は、字の位置の 1px 未満の違いで数が変わる
        expect(Math.abs(rest / plain - 1), `${rest} と ${plain}`).toBeLessThan(0.1);
        expect(Math.abs(peak / plain - 1.28 ** 2), `${peak} と ${plain}`).toBeLessThan(0.16);
    });

    // 計算済みの値は合っていても、層の作り方しだいで画面に出ないことがある
    test('明滅と流れる破線が、画面の絵に出ている', async ({ page }) => {
        const body = (last: string): string => `- 甲 $a\n- 中\n- 乙 $b\n- 間\n- ${last}\n`;
        await addStyle(page, '.app .markdag { --markdag-diff-added: rgb(0, 160, 0); --markdag-diff-removed: rgb(255, 0, 0); --markdag-diff-ins-bg: rgb(0, 255, 0); }');
        await page.evaluate(() => (document.documentElement.className = 'app'));
        await draw(page, doc(`${body('消える')}`, '$a --> $b'), doc(`${body('足す もの')}`));
        const darkest = (points: Array<[number, number, number]>): number => Math.max(...points.map(([, green]) => 255 - green));
        const inkOf = async (selector: string): Promise<number> => {
            const clip = await page.evaluate((selector) => {
                const { x, y, width, height } = (document.querySelector(selector) as Element).getBoundingClientRect();
                return { x, y, width, height };
            }, selector);
            return (await inksOf(page, clip, 6)).reduce((sum, ink) => sum + ink, 0);
        };
        const seen = { relation: [] as number[], ghost: [] as number[], tint: [] as number[], flow: [] as number[] };
        for (let round = 0; round < 9; round += 1) {
            seen.relation.push(darkest(await alongPath(page, 'path.mdag-diff-line[data-line="relation"]', 60)));
            const flow = await alongPath(page, 'path.mdag-diff-line[data-line="flow"]', 120);
            seen.flow.push(flow.filter(([red]) => red < 128).length / flow.length);
            seen.ghost.push(await inkOf('.mdag-diff-ghost[data-diff="removed"] .mdag-content'));
            seen.tint.push(await inkOf('.mdag-diff-pulse[data-pulse="node"]'));
            await page.waitForTimeout(140);
        }
        const swing = (values: number[]): number => (Math.max(...values) - Math.min(...values)) / Math.max(...values);
        expect(swing(seen.relation), `関係の線 ${seen.relation.join()}`).toBeGreaterThan(0.3);
        expect(swing(seen.ghost), `残像 ${seen.ghost.join()}`).toBeGreaterThan(0.3);
        // 破線の絵が 1 枚だけ見えていれば、線の半分ほどが抜けている
        for (const share of seen.flow) expect(share, `流れる線 ${seen.flow.join()}`).toBeGreaterThan(0.3);
        for (const share of seen.flow) expect(share, `流れる線 ${seen.flow.join()}`).toBeLessThan(0.85);
    });

    test('増えた文字に重ねた色の明滅が、画面の絵に出ている', async ({ page }) => {
        await addStyle(page, '.app .markdag { --markdag-diff-ins-bg: rgb(255, 255, 255); --markdag-diff-added: rgb(0, 0, 0); }');
        await page.evaluate(() => (document.documentElement.className = 'app'));
        await draw(page, '# 計画\n\n- 同じ 見出し 古古古古\n', '# 計画\n\n- 同じ 見出し 新新新新\n');
        const whites: number[] = [];
        for (let round = 0; round < 9; round += 1) {
            whites.push(await shareOf(page, '.mdag-diff-ins', [255, 255, 255], 12));
            await page.waitForTimeout(170);
        }
        expect(Math.max(...whites) - Math.min(...whites), whites.join()).toBeGreaterThan(0.2);
    });

    test('ふくらむ印のあるノードも、はみ出した中身まで含めた大きさで置く', async ({ page }) => {
        const long = '枠から あふれる 長い 見出し'.repeat(4);
        const lines = (diffFrom?: string): Promise<Array<string | null>> =>
            page.evaluate(
                async ([after, before]) => {
                    const { lab, painted } = window as unknown as LookPage;
                    const diagram = lab.draw(after as string, before === undefined ? {} : { diffFrom: before });
                    await painted();
                    // 動き始めてからの配置を見る
                    diagram.view.setFolded([1]);
                    diagram.view.setFolded([]);
                    await painted();
                    return [...document.querySelectorAll('.mdag-underline')].map((line) => line.getAttribute('d') ?? `${line.getAttribute('x1')},${line.getAttribute('y1')},${line.getAttribute('x2')}`);
                },
                [`# 計画\n\n- [/] ${long}\n- 次\n`, diffFrom] as const,
            );
        await addStyle(page, '.mdag-box { width: 150px !important; } .mdag-content { white-space: nowrap; }');
        const plain = await lines();
        expect(new Set(plain).size).toBeGreaterThan(2);
        expect(await lines(`# 計画\n\n- [ ] ${long}\n- 次\n`)).toEqual(plain);
        expect((await moving(page)).some((name) => name.includes('mdag-diff-swell'))).toBe(true);
        // 枠からあふれる例になっている
        expect(await page.evaluate(() => [...document.querySelectorAll('.mdag-nodes .mdag-box')].some((box) => box.scrollWidth > (box as HTMLElement).offsetWidth))).toBe(true);
    });

    test('ふくらむ印は 1.28 倍、色帯は縦 1.25 倍まで', async ({ page }) => {
        await draw(page);
        const scales = await page.evaluate(() => {
            const most = (animation: Animation | undefined): string => {
                if (!animation) return 'ない';
                animation.pause();
                animation.currentTime = 1600 * 3 + 800;
                const { target, pseudoElement } = animation.effect as KeyframeEffect;
                return getComputedStyle(target as Element, pseudoElement ?? undefined).transform;
            };
            const of = (selector: string, pseudo?: string): string =>
                most(document.getAnimations().find((animation) => (animation.effect as KeyframeEffect).target?.matches(selector) && ((animation.effect as KeyframeEffect).pseudoElement ?? undefined) === pseudo));
            return [of('svg[data-diff-task]'), of('.mdag-content', '::before'), of('.mdag-diff-pulse[data-pulse="band"]')];
        });
        expect(scales).toEqual(['matrix(1.28, 0, 0, 1.28, 0, 0)', 'matrix(1.28, 0, 0, 1.28, 0, 0)', 'matrix(1, 0, 0, 1.25, 0, 0)']);
    });

    test('消えたノードの残像だけが明滅し、動いた元の残像は動かない', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.mdag-diff-ghost')].map((ghost) => `${ghost.dataset.diff} ${ghost.getAnimations({ subtree: true }).length}`));
        expect([...new Set(found)].sort()).toEqual(['moved 0', 'removed 1']);
    });

    test('吹き出しの中の増えた文字と消えた文字も動く', async ({ page }) => {
        const head = '---\nmarkdag: { details: { display: click } }\n---\n';
        await draw(page, `${head}# 計画\n\n- 項目\n    > 前の 説明\n`, `${head}# 計画\n\n- 項目\n    > 後の 説明\n`);
        await page.locator('.mdag-note-mark:visible').click();
        const found = await page.evaluate(() =>
            document.getAnimations().flatMap((animation) => {
                const { target } = animation.effect as KeyframeEffect;
                return target?.closest('.mdag-popover') ? [target.classList[0]] : [];
            }),
        );
        expect(found.sort()).toEqual(['mdag-diff-del', 'mdag-diff-ins']);
    });
});

test.describe('薄れ方', () => {
    // 薄れていくものは 2 つの時計で動く: CSS の動きと、ページのタイマー (線のぼかし、終わりの片付け)。
    // 混んだ Mac では、決まった時間を待っても、2 つとも同じだけ進んでいるとは限らない。
    // ページの時計は偽にし、CSS の動きは始まった所で一時停止して、どちらもテストが同じ経過の時刻まで進める
    test('clearDiff の時間をかけて印が消え、ぼかしが外れ、終わるまで場所は動かない', async ({ page }) => {
        await page.clock.install();
        await draw(page);
        await page.clock.pauseAt(Date.now() + 60_000);
        const started = await page.evaluate(async () => {
            const { diagram, styleOf, nodeOf } = window as unknown as LookPage;
            const root = document.querySelector('#host') as HTMLElement;
            nodeOf('変わらない').id = 'same';
            nodeOf('後の 見出し です').id = 'changed';
            const places = (): string => [...document.querySelectorAll<HTMLElement>('.mdag-nodes > .mdag-node')].map((node) => node.style.transform).join();
            const alpha = (selector: string, name: string): number => Number(/rgba\(.*, ([\d.]+)\)/.exec(styleOf(selector, name))?.[1] ?? 1);
            const look = (): Record<string, number> => ({
                same: Number(styleOf('#same .mdag-box', 'opacity')),
                blur: Number(/blur\(([\d.]+)px\)/.exec(styleOf('#same .mdag-box', 'filter'))?.[1] ?? 0),
                line: Number(document.querySelector('.mdag-diff-blur feGaussianBlur')?.getAttribute('stdDeviation')),
                edge: Number(styleOf('.mdag-edge:not([data-diff])', 'opacity')),
                del: Number(styleOf('.mdag-diff-del', 'opacity')),
                ghosts: Number(styleOf('.mdag-diff-ghosts', 'opacity')),
                lines: Number(styleOf('.mdag-diff-lines', 'opacity')),
                pulses: Number(styleOf('.mdag-diff-pulses', 'opacity')),
                copies: Number(styleOf('.mdag-diff-copies', 'opacity')),
                outline: alpha('.mdag-nodes > [data-diff="added"] .mdag-box', 'outline-color'),
                veil: alpha('#changed .mdag-content', '-webkit-text-fill-color'),
            });
            const before = places();
            let isDone = false;
            void diagram.clearDiff(900).then(() => (isDone = true));
            await Promise.resolve();
            const marked = root.hasAttribute('data-diff-fading');
            // スタイルを確定させると、薄れる動きが始まる
            look();
            // 薄れる動き (CSS の transition と、名前が mdag-fading- の animation) が、手で進める前から動いていたか
            const fading = document.getAnimations().filter((animation) => animation instanceof CSSTransition || (animation as CSSAnimation).animationName?.startsWith('mdag-fading-'));
            const states = fading.map((animation) => ({ state: animation.playState, duration: (animation.effect as AnimationEffect).getComputedTiming().duration }));
            // 明滅などの繰り返しは、薄れ始めた所から続ける。どの動きも、その場で止めてから、テストが決めた分だけ進める
            const running = document.getAnimations().map((animation) => ({ animation, from: Number(animation.currentTime), fades: fading.includes(animation) }));
            for (const { animation } of running) animation.pause();
            Object.assign(window, {
                fadeAt: (elapsed: number) => {
                    for (const { animation, from, fades } of running) animation.currentTime = (fades ? 0 : from) + elapsed;
                    return { look: look(), still: places() === before, isDone, fading: root.hasAttribute('data-diff-fading') };
                },
                fadeEnd: () => ({ isDone, left: [root.hasAttribute('data-diff-fading'), root.hasAttribute('data-diff'), document.querySelectorAll('[class*="mdag-diff"]').length] }),
            });
            return { marked, states };
        });
        type FadePage = { fadeAt: (elapsed: number) => { look: Record<string, number>; still: boolean; isDone: boolean; fading: boolean }; fadeEnd: () => { isDone: boolean; left: unknown[] } };
        const at = (elapsed: number) => page.evaluate((elapsed) => (window as unknown as FadePage).fadeAt(elapsed), elapsed);
        expect(started.marked).toBe(true);
        expect(started.states.length).toBeGreaterThan(0);
        expect(started.states.filter(({ state, duration }) => state !== 'running' || duration !== 900)).toEqual([]);
        await page.clock.runFor(450);
        const middle = await at(450);
        await page.clock.runFor(410);
        const last = await at(860);
        for (const { still, isDone, fading } of [middle, last]) expect({ still, isDone, fading }).toEqual({ still: true, isDone: false, fading: true });
        for (const [name, start, end] of [['same', 0.55, 1], ['blur', 1, 0], ['line', 1, 0], ['edge', 0.55, 1], ['ghosts', 1, 0], ['lines', 1, 0], ['pulses', 1, 0], ['copies', 1, 0], ['outline', 1, 0], ['veil', 0, 1]] as const) {
            const [half, late] = [middle.look[name] as number, last.look[name] as number];
            const [low, high] = [Math.min(start, end), Math.max(start, end)];
            expect(half, name).toBeGreaterThan(low + (high - low) * 0.1);
            expect(half, name).toBeLessThan(high - (high - low) * 0.1);
            expect(Math.abs(late - end), `${name} の終わり`).toBeLessThan(0.2);
        }
        expect(last.look.del).toBeLessThan(0.2);
        await page.clock.runFor(40);
        expect(await page.evaluate(() => (window as unknown as FadePage).fadeEnd())).toEqual({ isDone: true, left: [false, false, 0] });
    });

    test('図の線、下線、枠、開閉の丸のぼかしは、WebKit では薄れ始めに外れ、ほかでは終わりまで弱まっていく。文字のぼかしと、線の薄さは、どちらでも少しずつ戻る', async ({ page, browserName }) => {
        const framed = (body: string): string => doc(body).replace('label: 表,', 'label: 表, boundary: true,');
        await draw(page, framed('- 変わらない %fe\n    - 子 %fe\n- 前の 見出し\n'), framed('- 変わらない %fe\n    - 子 %fe\n- 後の 見出し\n'));
        const found = await page.evaluate(async () => {
            const { diagram, styleOf, lab, nodeOf } = window as unknown as LookPage;
            nodeOf('変わらない').id = 'same';
            const frame = (): Promise<unknown> => new Promise(requestAnimationFrame);
            const lines = ['.mdag-edge', '.mdag-underline', '.mdag-frame', '.mdag-frame-label', '.mdag-fold'].map((name) => `${name}:not([data-diff])`);
            const look = () => ({
                blurred: lines.map((name) => styleOf(name, 'filter') !== 'none'),
                opacity: Number(styleOf('.mdag-edge:not([data-diff])', 'opacity')),
                text: Number(/blur\(([\d.]+)px\)/.exec(styleOf('#same .mdag-box', 'filter'))?.[1] ?? 0),
            });
            const shown = look();
            const done = diagram.clearDiff(1200);
            await frame();
            await frame();
            const first = look();
            await lab.sleep(500);
            const middle = look();
            await done;
            return { shown, first, middle, rest: document.querySelectorAll('.mdag-diff-blur').length };
        });
        const isKept = browserName !== 'webkit';
        expect(found.shown).toEqual({ blurred: [true, true, true, true, true], opacity: 0.55, text: 1 });
        for (const { blurred } of [found.first, found.middle]) expect(blurred).toEqual([isKept, isKept, isKept, isKept, isKept]);
        expect(found.first.opacity).toBeLessThan(0.65);
        expect(found.first.text).toBeGreaterThan(0.8);
        expect(found.middle.opacity).toBeGreaterThan(0.6);
        expect(found.middle.opacity).toBeLessThan(0.97);
        expect(found.middle.text).toBeGreaterThan(0.1);
        expect(found.middle.text).toBeLessThan(0.9);
        expect(found.rest).toBe(0);
    });

    test('薄れ始めに濃さが飛ばない。明滅の一番薄いときに既読にすると、そこから薄れる', async ({ page }) => {
        await draw(page, '# 計画\n\n- 同じ 見出し 古\n- 消える\n', '# 計画\n\n- 同じ 見出し 新\n');
        const found = await page.evaluate(async () => {
            const { diagram, styleOf } = window as unknown as LookPage;
            const names = ['.mdag-diff-del', '.mdag-diff-ghosts .mdag-box'];
            const read = (): number[] => names.map((name) => Number(styleOf(name, 'opacity')));
            const frame = (): Promise<unknown> => new Promise(requestAnimationFrame);
            // 出したばかりの動きは、次のコマで位相がそろう
            const isAligned = (): boolean => document.getAnimations().filter((animation) => (animation as CSSAnimation).animationName === 'mdag-diff-blink').every(({ startTime }) => startTime === 0);
            while (!isAligned() || Math.max(...read()) > 0.35) await frame();
            void diagram.clearDiff(2000);
            await frame();
            await frame();
            return read();
        });
        for (const opacity of found) expect(opacity, found.join()).toBeLessThan(0.55);
    });

    test('薄れていく途中の濃さが、線と残像の絵に出ている', async ({ page }) => {
        await draw(page, doc('- 甲\n- 中\n- 消える\n'), doc('- 甲\n- 中\n'));
        const selector = 'path.mdag-diff-line[data-line="ghost"]';
        const inkOf = async (): Promise<number> => Math.max(...(await alongPath(page, selector, 80)).map(([, green]) => 255 - green));
        const start = await inkOf();
        await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as LookPage;
            void diagram.clearDiff(3000);
            await lab.sleep(1500);
        });
        const middle = await inkOf();
        expect(start).toBeGreaterThan(80);
        expect(middle).toBeGreaterThan(start * 0.1);
        expect(middle).toBeLessThan(start * 0.85);
    });

    test('薄れ終わる直前と直後で、印の跡が画面に残らない', async ({ page, browserName }) => {
        // 大きさの変わらない差分だけにして、画面の絵を比べる
        await page.evaluate(() => {
            const wait = window.setTimeout.bind(window);
            const held: Array<() => void> = [];
            Object.assign(window, {
                release: () => held.splice(0).forEach((run) => run()),
                setTimeout: (run: () => void, ms?: number) => (ms === 300 ? (held.push(run), 0) : wait(run, ms)),
            });
        });
        const AFTER_FADE = doc('- 甲 $a\n    - 子\n- 乙 前後 $b\n- 丙 $c\n- [x] 丁\n- **戊**\n- 足す\n', '$a --> $c', '$a --> $b');
        await draw(page, doc('- 甲 $a\n    - 子\n- 乙 前 $b\n- 丙 $c\n- [ ] 丁\n- 戊\n', '$a --> $c'), AFTER_FADE);
        await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as LookPage;
            void diagram.clearDiff(300);
            await lab.sleep(700);
        });
        const before = await page.locator('#host').screenshot();
        await page.evaluate(async () => {
            (window as unknown as { release: () => void }).release();
            await (window as unknown as LookPage).painted();
        });
        const after = await page.locator('#host').screenshot();
        expect(await page.locator('[class*="mdag-diff"]').count()).toBe(0);
        // 枠や地の色が残っていれば、箱の周りに沿って何十か所にもなる
        // Firefox は、filter の掛かった要素 (強さ 0 のぼかしでも) を 1 画素より小さくずらして描くので、その分は除いて比べる
        const reach = browserName === 'firefox' ? 1 : 0;
        const gap = await gapsOf(page, before, after, reach);
        expect(gap.length, gap.join(' ')).toBeLessThan(6);
        const leftover = (): Promise<Array<string | null>> => page.evaluate(() => ['.mdag-viewport', '.mdag-popover', '#host'].map((name) => (document.querySelector(name) as Element).outerHTML.replace(/>[^]*/, '').replace(' style=""', '')));
        const left = await leftover();
        // 新しく描いた図とも同じ (太字の縁の 1px 未満のにじみだけは違うことがある)
        await page.evaluate(async (after) => {
            (window as unknown as LookPage).lab.draw(after);
            await (window as unknown as LookPage).painted();
        }, AFTER_FADE);
        expect(await leftover()).toEqual(left);
        const fresh = await gapsOf(page, after, await page.locator('#host').screenshot());
        expect(fresh.length, fresh.join(' ')).toBeLessThan(3);
    });

    // 混んだ Mac では、移る 350ms の間に 2 こましか描かれないことがある。ページの時計を偽にし、1 こま分ずつ進めて、描かれた場所を読む
    test('薄れ終わったあと、残像の分を詰める配置は動いて移り、表示位置は変わらない', async ({ page }) => {
        await page.clock.install();
        await draw(page, BEFORE, AFTER, { animate: true });
        await page.clock.pauseAt(Date.now() + 60_000);
        // 比べる元は、既読にする直前に読む (既読にする呼び出しの中で表示位置が動いても見つけられるように)
        const start = await page.evaluate(() => {
            const { diagram, idOf } = window as unknown as LookPage;
            const node = document.querySelector<HTMLElement>(`.mdag-node[data-id="${idOf('終わり')}"]`) as HTMLElement;
            let isDone = false;
            const moveAt = () => ({ y: Number(/, ([-\d.e]+)px/.exec(node.style.transform)?.[1]), isDone, transform: JSON.stringify(diagram.view.getTransform()) });
            Object.assign(window, { moveAt });
            const before = moveAt();
            void diagram.clearDiff(200).then(() => (isDone = true));
            return before;
        });
        const at = () => page.evaluate(() => (window as unknown as { moveAt: () => { y: number; isDone: boolean; transform: string } }).moveAt());
        await page.clock.runFor(199);
        expect(await at()).toEqual({ ...start, isDone: false });
        await page.clock.runFor(1);
        const path = [await at()];
        expect(path[0]?.isDone).toBe(true);
        for (let frame = 0; frame < 60; frame += 1) {
            await page.clock.runFor(16);
            path.push(await at());
        }
        const to = path.at(-1)?.y as number;
        const share = path.map(({ y }) => (y - start.y) / (to - start.y));
        expect(Math.abs(to - start.y)).toBeGreaterThan(20);
        expect(share[0]).toBeLessThan(0.2);
        expect(share.filter((value) => value > 0.02 && value < 0.98).length).toBeGreaterThan(2);
        expect(path.map(({ transform }) => transform)).toEqual(path.map(() => start.transform));
    });

    test('薄れている途中で新しい差分に替えると、薄さが残らない', async ({ page }) => {
        await draw(page);
        const found = await page.evaluate(
            async ([before, after]) => {
                const { diagram, lab, styleOf, painted } = window as unknown as LookPage;
                void diagram.clearDiff(5000);
                await lab.sleep(80);
                diagram.update(`${after}- もう 1 つ\n`, { diffFrom: before });
                await painted();
                return [document.querySelector('#host')?.hasAttribute('data-diff-fading'), styleOf('.mdag-diff-ghosts', 'opacity'), styleOf('.mdag-nodes > .mdag-node:not([data-diff]) .mdag-box', 'opacity'), document.querySelector('.mdag-diff-blur feGaussianBlur')?.getAttribute('stdDeviation')];
            },
            [BEFORE, AFTER] as const,
        );
        expect(found).toEqual([false, '1', '0.55', '1']);
    });
});

test.describe('動きを減らす設定', () => {
    const still = async (page: Page): Promise<void> => {
        await expect.poll(() => moving(page)).toEqual([]);
        const found = await page.evaluate(() => {
            const { styleOf } = window as unknown as LookPage;
            const isShown = (element: Element): boolean => element.getClientRects().length > 0 && getComputedStyle(element).display !== 'none';
            return {
                copies: [...document.querySelectorAll('.mdag-diff-copy, .mdag-diff-glow')].filter(isShown).length,
                frames: [...document.querySelectorAll('.mdag-diff-frame')].filter((frame) => getComputedStyle(frame).display !== 'none' && getComputedStyle(frame).opacity === '1').length,
                pulses: [...document.querySelectorAll('.mdag-diff-pulses [data-pulse]')].filter(isShown).length,
                ins: styleOf('.mdag-diff-ins', 'text-decoration-line'),
                del: [styleOf('.mdag-diff-del', 'text-decoration-line'), styleOf('.mdag-diff-del', 'opacity')],
                ghosts: [...new Set([...document.querySelectorAll('.mdag-diff-ghost .mdag-box')].map((box) => `${getComputedStyle(box).outlineStyle} ${getComputedStyle(box).opacity}`))],
                gone: styleOf('.mdag-diff-blink', 'opacity'),
            };
        });
        expect(found).toEqual({ copies: 0, frames: 1, pulses: 0, ins: 'underline', del: ['line-through', '1'], ghosts: ['dotted 1'], gone: '1' });
    };

    test('動いているものがなく、止まった形でも増えた・消えた・動いたが分かれる', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await draw(page);
        await still(page);
    });

    test('途中で設定が替わったら追う', async ({ page }) => {
        await draw(page);
        const before = await moving(page);
        expect(before.length).toBeGreaterThan(8);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await still(page);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await expect.poll(async () => (await moving(page)).sort()).toEqual(before.sort());
    });

    test('既読にすると、薄れさせずにすぐ差分のない図に戻る', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await draw(page);
        const left = await page.evaluate(async () => {
            const { diagram, lab } = window as unknown as LookPage;
            const done = diagram.clearDiff(5000).then(() => 'done');
            return [await Promise.race([done, lab.sleep(100)]), document.querySelectorAll('[class*="mdag-diff"]').length];
        });
        expect(left).toEqual(['done', 0]);
    });

    test('図を片付けたら、設定の監視も外れる', async ({ page }) => {
        const counts = await page.evaluate(
            async ([before, after]) => {
                const target = window as unknown as LookPage;
                let listening = 0;
                const own = window.matchMedia.bind(window);
                window.matchMedia = (query) => {
                    const list = own(query);
                    const [add, remove] = [list.addEventListener.bind(list), list.removeEventListener.bind(list)];
                    list.addEventListener = ((...args: Parameters<typeof add>) => (listening++, add(...args))) as typeof list.addEventListener;
                    list.removeEventListener = ((...args: Parameters<typeof remove>) => (listening--, remove(...args))) as typeof list.removeEventListener;
                    return list;
                };
                const plain = target.lab.draw(after as string);
                const counts = [listening];
                plain.update(after as string, { diffFrom: before });
                counts.push(listening);
                plain.update(`${after}- 次\n`, { diffFrom: before });
                counts.push(listening);
                await plain.clearDiff(0);
                counts.push(listening);
                plain.update(after as string, { diffFrom: before });
                plain.destroy();
                counts.push(listening);
                return counts;
            },
            [BEFORE, AFTER] as const,
        );
        expect(counts).toEqual([0, 1, 1, 0, 0]);
    });
});

test.describe('強制カラー', () => {
    test('影で描く文字とぼかしを使わず、枠、下線、取り消し線で見せる', async ({ page }) => {
        await page.emulateMedia({ forcedColors: 'active' });
        await draw(page);
        test.skip(!(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)), '強制カラーを試せないブラウザ');
        const found = await page.evaluate(() => {
            const { styleOf, nodeOf } = window as unknown as LookPage;
            nodeOf('変わらない').id = 'same';
            nodeOf('後の 見出し です').id = 'changed';
            const [text, gray] = ['CanvasText', 'GrayText'].map((color) => {
                const probe = document.createElement('i');
                probe.style.color = color;
                document.body.append(probe);
                const { color: found } = getComputedStyle(probe);
                probe.remove();
                return found;
            });
            const isText = (color: string): string => (color === text ? 'CanvasText' : color === gray ? 'GrayText' : color);
            return {
                same: [styleOf('#same .mdag-box', 'filter'), styleOf('#same .mdag-box', 'opacity'), isText(styleOf('#same .mdag-box', 'color'))],
                changed: [styleOf('#changed .mdag-content', 'text-shadow'), isText(styleOf('#changed .mdag-content', '-webkit-text-fill-color'))],
                ins: [styleOf('.mdag-diff-ins', 'text-decoration-line'), isText(styleOf('.mdag-diff-ins', '-webkit-text-fill-color'))],
                del: styleOf('.mdag-diff-del', 'text-decoration-line'),
                pulses: styleOf('.mdag-diff-pulses', 'display'),
                added: styleOf('.mdag-nodes > [data-diff="added"] .mdag-box', 'outline-style'),
                edge: styleOf('.mdag-edge:not([data-diff])', 'filter'),
            };
        });
        expect(found).toEqual({
            same: ['none', '1', 'GrayText'],
            changed: ['none', 'GrayText'],
            ins: ['underline', 'CanvasText'],
            del: 'line-through',
            pulses: 'none',
            added: 'solid',
            edge: 'none',
        });
    });
});

test('ズームの代わりの絵の間は、箱の中の印と動きを止める', async ({ page }) => {
    await draw(page);
    const before = await moving(page);
    const during = await page.evaluate(async () => {
        const { moving, painted } = window as unknown as LookPage;
        document.querySelector('#host')?.setAttribute('data-lod', '');
        await painted();
        const isShown = (selector: string): boolean => [...document.querySelectorAll(selector)].some((element) => element.getClientRects().length > 0);
        return { moving: [...new Set(moving())].sort(), pulses: isShown('.mdag-diff-pulses [data-pulse]'), copies: isShown('.mdag-diff-copy') };
    });
    expect(during.pulses).toBe(false);
    // 残るのは、箱の外の線とコピーと、箱ごと透ける残像
    expect(during.moving.filter((name) => !/^mdag-(?:diff-frame|diff-blink|diff-copy|diff-glow|box):/.test(name))).toEqual([]);
    await page.evaluate(() => document.querySelector('#host')?.removeAttribute('data-lod'));
    await expect.poll(async () => (await moving(page)).sort()).toEqual(before.sort());
});

test('Shadow DOM の中の図でも、線のぼかしと流れる破線が効く', async ({ page }) => {
    const found = await page.evaluate(
        async ([before, after]) => {
            const { lab, painted } = window as unknown as LookPage;
            // 見た目の規則は、初めの描画でページに入る
            lab.draw(after as string);
            const host = lab.host();
            const root = host.attachShadow({ mode: 'open' });
            for (const link of document.querySelectorAll('link[rel="stylesheet"], style')) root.append(link.cloneNode(true));
            const inner = document.createElement('div');
            inner.style.cssText = 'width: 900px; height: 600px';
            root.append(inner);
            await new Promise((resolve) => setTimeout(resolve, 200));
            const diagram = lab.core.render(inner, after as string, { animate: false, diffFrom: before });
            await painted();
            const id = /url\("?#([^")]+)"?\)/.exec(getComputedStyle(root.querySelector('.mdag-edge:not([data-diff])') as Element).filter)?.[1] ?? '';
            const frames = [...root.querySelectorAll('.mdag-diff-frame use')].map((use) => use.getAttribute('href')?.slice(1) ?? '');
            const seen = [root.getElementById(id)?.localName, frames.length > 0 && frames.every((target) => root.getElementById(target) !== null), inner.getAnimations({ subtree: true }).length > 8];
            diagram.destroy();
            return seen;
        },
        [BEFORE, AFTER] as const,
    );
    expect(found).toEqual(['filter', true, true]);
});
