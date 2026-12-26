// 図の中の検索のうち、受け入れの例の操作では書けない所を、配布物を読んだページで確かめる: 図を片付けずに描き直すか外すこと、
// 受け口 (欄の change、onFoldChange) の中でアプリがすること、ボタンを押している間の差し替え、右から左の頁、画面に出る文字の色、
// 同じ名前の枠が 2 つあるときの、名前の入力が出る枠。
// どのブラウザでも動く書き方にする。先に npm run build
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { mountEditor } from '../src/editor';
import type { attachSearch, MarkdagDiagram, render } from '../src/index';
import { watchSearchPage } from '../test/acceptance/search-session';
import { matchInks } from './match-ink';

interface SearchWindow extends Window {
    entries: { render: typeof render; attachSearch: typeof attachSearch };
    diagram: MarkdagDiagram;
    lastKey: KeyboardEvent | null;
}

const OPEN = 'ControlOrMeta+f';
const FIGURE = '#figure-1';
const listed = (...names: string[]): string => `# 計画\n${names.map((name) => `- ${name}\n`).join('')}`;

test.beforeAll(() => {
    for (const file of ['markdag.js', 'style.css', 'markdag.wasm']) {
        if (!existsSync(resolve('dist', file))) throw new Error(`dist/${file} がない (npm run build を先に実行する)`);
    }
});

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
    errors = await watchSearchPage(page);
    await page.goto('/test/acceptance/search-stage.html?from=dist');
    await page.waitForFunction(() => 'searchStage' in window);
    await page.addScriptTag({ type: 'module', content: `import * as entries from '/dist/markdag.js'; window.entries = entries;` });
    await page.waitForFunction(() => 'entries' in window);
    await page.evaluate((figure) => {
        const target = window as unknown as SearchWindow;
        Object.assign((document.querySelector(figure) as HTMLElement).style, { width: '900px', height: '600px' });
        target.lastKey = null;
        window.addEventListener('keydown', (event) => (target.lastKey = event));
    }, FIGURE);
});

test.afterEach(() => expect(errors).toEqual([]));

// 前の図を片付けずに描く
async function draw(page: Page, source: string, theme: 'light' | 'dark' = 'light'): Promise<void> {
    await page.evaluate(
        ({ figure, source, theme }) => {
            const target = window as unknown as SearchWindow;
            target.diagram = target.entries.render(document.querySelector(figure) as HTMLElement, source, { injectStyle: false, theme });
        },
        { figure: FIGURE, source, theme },
    );
    await still(page);
}

// ノードと検索バーが 3 コマ続けて同じ所にあるまで待つ
const still = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        const shape = (): string =>
            JSON.stringify(
                [...document.querySelectorAll('.mdag-node, .mdag-search, .mdag-popover')].map((element) => {
                    const { left, top, width, height } = element.getBoundingClientRect();
                    return [left, top, width, height];
                }),
            );
        for (let last = shape(), same = 0; same < 3; ) {
            await new Promise((done) => requestAnimationFrame(done));
            const now = shape();
            same = now === last ? same + 1 : 0;
            last = now;
        }
    });

const openByApi = (page: Page): Promise<void> =>
    page.evaluate(() => {
        const { entries, diagram } = window as unknown as SearchWindow;
        entries.attachSearch(diagram.view).open();
    });
const update = (page: Page, source: string): Promise<void> => page.evaluate((text) => void (window as unknown as SearchWindow).diagram.update(text), source);
const hoverFigure = (page: Page): Promise<void> => page.mouse.move(450, 570);
const names = (page: Page): Promise<string[]> => page.locator('.mdag-search-name').allTextContents();
const current = (page: Page) => page.locator('.mdag-search-item[aria-selected="true"] .mdag-search-name');

test.describe('⌘F を受ける図 @search', () => {
    test('同じ要素へ、片付けずに描き直したあとの ⌘F は、見えている図の検索を開く @search', async ({ page }) => {
        await draw(page, listed('旧決済 A', '旧決済 B', '旧決済 C'));
        await draw(page, listed('決済 A', '決済 B', '決済 C'));
        await hoverFigure(page);
        await page.keyboard.press(OPEN);
        await expect(page.locator('.mdag-search')).toHaveCount(1);
        await page.keyboard.type('決済');
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 3');
        expect(await names(page)).toEqual(['決済 A', '決済 B', '決済 C']);
    });

    const hidings: Array<[string, () => void]> = [
        ['頁から外した図', () => document.querySelector('#figure-1')?.remove()],
        ['display: none にした図', () => void ((document.querySelector('#figure-1') as HTMLElement).style.display = 'none')],
        ['display: none にした要素の中の図', () => void ((document.querySelector('#stage') as HTMLElement).style.display = 'none')],
    ];
    for (const [name, hide] of hidings) {
        test(`${name}は、マウスカーソルが図のあった所のままでも ⌘F を受けず、ブラウザに任せる @search`, async ({ page }) => {
            await draw(page, listed('決済 A', '決済 B'));
            const figure = await page.locator(FIGURE).elementHandle();
            await hoverFigure(page);
            await page.evaluate(hide);
            await page.keyboard.press(OPEN);
            const taken = await page.evaluate((root) => ({ stopped: (window as unknown as SearchWindow).lastKey?.defaultPrevented, bars: root?.querySelectorAll('.mdag-search').length }), figure);
            expect(taken).toEqual({ stopped: false, bars: 0 });
        });
    }
});

test.describe('アプリの受け口の中ですること @search', () => {
    test('open() で図の外の欄からフォーカスが外れ、その change で文書が差し替わっても、入力欄に続けて打てる @search', async ({ page }) => {
        await draw(page, listed('決済 A'));
        await page.evaluate((next) => {
            document.querySelector('#outside-input')?.addEventListener('change', () => void (window as unknown as SearchWindow).diagram.update(next));
        }, listed('決済 A', '決済 B', '決済 C'));
        await page.locator('#outside-input').click();
        await page.keyboard.type('x');
        await openByApi(page);
        await expect(page.locator('.mdag-search')).toHaveCount(1);
        await expect(page.locator('.mdag-search-input')).toBeFocused();
        await page.keyboard.type('決済');
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 3');
        await expect(page.locator('#outside-input')).toHaveValue('x');
    });

    test('beforeDetailsShow が断ると、詳細に一致したノードへ移っても吹き出しは出ない。件数と一覧には残る @search', async ({ page }) => {
        await draw(page, '---\nmarkdag: {}\n---\n# 計画\n- 甲\n    > 決済の控え\n- 乙\n    > 決済の写し\n');
        await page.evaluate(() => void (window as unknown as SearchWindow).diagram.view.addHooks({ beforeDetailsShow: (node) => node.refText !== '甲' }));
        await openByApi(page);
        await page.keyboard.type('決済');
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 2');
        await still(page);
        await expect(page.locator('.mdag-popover')).toBeHidden();
        expect(await names(page)).toEqual(['甲', '乙']);
        await page.keyboard.press('Enter');
        await expect(page.locator('.mdag-popover')).toContainText('決済の写し');
    });

    test('検索が枝を開いた知らせ (onFoldChange) の中で検索を外すと、検索が開いた吹き出しも閉じる @search', async ({ page }) => {
        await draw(page, '---\nmarkdag: {}\n---\n# 計画\n- 甲\n    - 決済 A\n- 乙 <!-- markdag: fold -->\n    - 決済 B\n        > 決済の控え\n');
        await openByApi(page);
        await page.keyboard.type('決済');
        await expect(current(page)).toHaveText('決済 A');
        await page.evaluate(() => {
            const { entries, diagram } = window as unknown as SearchWindow;
            diagram.view.addHooks({ onFoldChange: () => entries.attachSearch(diagram.view).destroy() });
        });
        await page.keyboard.press('Enter');
        await expect(page.locator('.mdag-search')).toHaveCount(0);
        await still(page);
        expect(await page.locator('.mdag-popover').filter({ visible: true }).count()).toBe(0);
    });
});

test('「中に N 件」にフォーカスを置いて Enter を押すと、枝が開いて入力欄へフォーカスが移り、Esc で閉じられる @search', async ({ page }) => {
    await draw(page, '# 計画\n- 決済 A\n- 開発 <!-- markdag: fold -->\n    - 決済 B\n');
    await openByApi(page);
    await page.keyboard.type('決済');
    // カーソルが図の上にあると、フォーカスがどこにもなくても Esc を受ける
    await page.mouse.move(990, 500);
    await page.locator('.mdag-search-inside').focus();
    await page.keyboard.press('Enter');
    await expect(current(page)).toHaveText('決済 B');
    await expect(page.locator('.mdag-search-inside')).toHaveCount(0);
    await expect(page.locator('.mdag-search-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.mdag-search')).toHaveCount(0);
});

test.describe('一覧の行を押している間に、外から文書が差し替わる @search', () => {
    // 「決済 C」の行を押し、離す前に差し替える。離した所には「決済 B」の行が来る
    async function pressThrough(page: Page, next: string): Promise<void> {
        await draw(page, listed('決済 A', '決済 B', '決済 C'));
        await openByApi(page);
        await page.keyboard.type('決済');
        await expect(current(page)).toHaveText('決済 A');
        await still(page);
        await page.locator('.mdag-search-item').nth(2).hover();
        await page.mouse.down();
        await update(page, next);
        await expect(page.locator('.mdag-search-name').nth(2)).toHaveText('決済 B');
        await page.mouse.up();
        await still(page);
    }

    test('番号がずれても、押した行のノードへ移る @search', async ({ page }) => {
        await pressThrough(page, listed('決済 Z', '決済 A', '決済 B', '決済 C'));
        await expect(current(page)).toHaveText('決済 C');
        await expect(page.locator('.mdag-search-count')).toHaveText('4 / 4');
    });

    test('押した行のノードが消えたら、離した所に来た行へは移らない @search', async ({ page }) => {
        await pressThrough(page, listed('決済 Z', '決済 A', '決済 B'));
        await expect(current(page)).toHaveText('決済 A');
        await expect(page.locator('.mdag-search-count')).toHaveText('2 / 3');
    });
});

test('右から左の頁 (dir="rtl") でも、件数は「2 / 10」の並びで見える @search', async ({ page }) => {
    await page.evaluate(() => void (document.documentElement.dir = 'rtl'));
    await draw(page, listed(...Array.from({ length: 10 }, (_, index) => `決済 ${index + 1}`)));
    await openByApi(page);
    await page.keyboard.type('決済');
    await page.locator('.mdag-search-item').nth(1).click();
    const count = page.locator('.mdag-search-count');
    await expect(count).toHaveText('2 / 10');
    // 1 文字ごとの四角を、画面の左から並べる
    const seen = await count.evaluate((element) => {
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const letters: Array<{ letter: string; left: number }> = [];
        for (let text = texts.nextNode() as Text | null; text; text = texts.nextNode() as Text | null) {
            for (let at = 0; at < text.data.length; at += 1) {
                const range = document.createRange();
                range.setStart(text, at);
                range.setEnd(text, at + 1);
                letters.push({ letter: text.data[at] as string, left: range.getBoundingClientRect().left });
            }
        }
        return letters.sort((a, b) => a.left - b.left).map(({ letter }) => letter).join('').replaceAll(' ', '');
    });
    expect(seen).toBe('2/10');
});

test('次の一致へ移って図が動いても、止まっているマウスカーソルの下に来たノードの詳細は出ない。カーソルを動かして乗せると出る @search', async ({ page }) => {
    const items = Array.from({ length: 60 }, (_, index) => (index === 0 ? '- 決済 A\n' : index === 59 ? '- 決済 B\n' : index === 58 ? '- 打ち合わせ\n    > 場所は 3 階\n' : `- 項目 ${index}\n`));
    await draw(page, `---\nmarkdag: {}\n---\n# 計画\n${items.join('')}`);
    await openByApi(page);
    await page.keyboard.type('決済');
    const note = page.locator('.mdag-node', { hasText: '打ち合わせ' }).locator('.mdag-content');
    const middle = async (): Promise<[number, number]> => {
        const { x, y, width, height } = (await note.boundingBox()) as { x: number; y: number; width: number; height: number };
        return [x + width / 2, y + height / 2];
    };
    // 移ったあとに「打ち合わせ」の来る所を先に調べ、戻してからカーソルをそこに置く
    await page.keyboard.press('Enter');
    await still(page);
    const landing = await middle();
    await page.keyboard.press('Shift+Enter');
    await still(page);
    await page.mouse.move(...landing);
    await page.keyboard.press('Enter');
    await still(page);
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.mdag-node')?.textContent, landing)).toContain('打ち合わせ');
    // 乗せてから出るまでの間 (0.25 秒) より長く待つ
    await page.waitForTimeout(500);
    await expect(page.locator('.mdag-popover')).toBeHidden();

    await page.mouse.move(landing[0], 595);
    await page.mouse.move(...landing);
    await expect(page.locator('.mdag-popover')).toContainText('場所は 3 階');
});

// 文字の種類ごとに、名前、右に出るグループの名前、タグ、薄いタスク、中止のタスク、リンク、打ち消し線、太字、コード、中に開いた詳細、塊と並ぶ名前と、入れ子の箇条書き
const LETTERS = `---
markdag:
    details:
        display: always
    tags:
        display: always
    tasks:
        dim:
            states: ['x']
---
# 計画
- 決済の画面
- 台 %決済の係 #owner:決済
- [x] 決済の札 #kind:決済
- [-] 決済の箱
- [決済の案内](https://example.com) と ~~決済の旧票~~
- **決済の太字** と \`決済.csv\`
- 控え
    > 決済の控え
- 決済の覚え
    > - 決済の親
    >     - 決済の子
`;

// 色を付ける範囲も CSS の値も正しいのに、文字が背景の色に塗りつぶされたブラウザがあった (Safari 26)。画面の画素で見る
for (const theme of ['light', 'dark'] as const) {
    test(`一致した文字は、どの種類の文字でも、地の色の上に文字の色で出る。検索を閉じると縁取りに戻る (${theme}) @search`, async ({ page, browserName }) => {
        await draw(page, LETTERS, theme);
        const halo = (): Promise<string[]> =>
            page.locator('.mdag-node .mdag-content').evaluateAll((all) => all.map((element) => [getComputedStyle(element).webkitTextStrokeWidth, getComputedStyle(element).textShadow].join(' ')));
        const before = await halo();
        await openByApi(page);
        await page.keyboard.type('決済');
        await page.locator('.mdag-search-item').first().click();
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 8');
        // 測る間だけ、一覧を隠し、全部の文字が図に入る所まで大きくする
        await page.addStyleTag({ content: '.mdag-search { visibility: hidden }' });
        await page.evaluate(() => {
            const { view } = (window as unknown as SearchWindow).diagram;
            view.fit();
        });
        await still(page);

        const inks = await matchInks(page, FIGURE);
        expect(inks.map(({ text, current }) => `${text}${current ? ' (今の一致)' : ''}`)).toEqual(['決済 (今の一致)', ...Array(13).fill('決済')]);
        for (const { owner, ink, plate, stroke, strokeIsText, order } of inks) {
            expect.soft(ink, `${owner} の文字の色の割合`).toBeGreaterThan(0.04);
            expect.soft(ink, `${owner} の文字の色の割合`).toBeLessThan(0.75);
            expect.soft(plate, `${owner} の地の色の割合`).toBeGreaterThan(0.06);
            expect.soft(plate, `${owner} の地の色の割合`).toBeLessThan(0.75);
            // Safari 27 からは縁取りがあっても画素に出ないので、Safari 26 が文字を塗るのに使う縁取りの値も見る。
            // 縁取りを先に塗る順のままだと、太さが 0 でも、箇条書きの文字が文字の色で縁取られて太くなる
            if (browserName === 'webkit') expect.soft({ stroke, strokeIsText, order }, `${owner} の縁取り`).toEqual({ stroke: '0px', strokeIsText: true, order: 'normal' });
        }

        await page.evaluate(() => {
            const { entries, diagram } = window as unknown as SearchWindow;
            entries.attachSearch(diagram.view).close();
        });
        expect(await halo()).toEqual(before);
        await expect(page.locator('[data-search-hit]')).toHaveCount(0);
    });
}

// 移る先の枠は、枝の開閉で、描いた順の 1 つ目から 2 つ目に替わる
const SPLIT = `---
markdag:
    groups:
        desk: { label: 決済の窓口, color: "#2A9D8F", boundary: true }
---
# 開店の準備
## 入口
- 呼び出しの番号 %desk
- 看板の発注
## 奥
- 案内の人 %desk
- 金庫の設置
`;

test('GUI 編集で、2 つに分かれた枠の 2 つ目が今の一致なら、Esc で閉じて Enter を押すと、その枠の所にグループの名前の入力が開く @search', async ({ page }) => {
    await page.addScriptTag({ type: 'module', content: `import { mountEditor } from '/dist/editor.js'; window.mountEditor = mountEditor;` });
    await page.waitForFunction(() => 'mountEditor' in window);
    await page.evaluate(
        ({ figure, source }) => {
            const target = window as unknown as { mountEditor: typeof mountEditor; editor: ReturnType<typeof mountEditor> };
            target.editor = target.mountEditor(document.querySelector(figure) as HTMLElement, source, { injectStyle: false, mode: 'edit' });
        },
        { figure: FIGURE, source: SPLIT },
    );
    await still(page);
    const entrance = page.locator('.mdag-fold[data-id="2"]');
    // 名前の左上がいちばん近い枠が、上から何番目か
    const nearest = (selector: string): Promise<number> =>
        page.evaluate((selector) => {
            const { left, top } = (document.querySelector(selector) as Element).getBoundingClientRect();
            const labels = [...document.querySelectorAll('.mdag-frame-label')].map((label) => label.getBoundingClientRect()).sort((a, b) => a.top - b.top);
            const far = labels.map((label) => Math.hypot(label.left - left, label.top - top));
            return labels.length === 2 ? far.indexOf(Math.min(...far)) : -1;
        }, selector);

    await entrance.click();
    await still(page);
    await page.keyboard.press(OPEN);
    await page.keyboard.type('決済');
    await expect(page.locator('.mdag-search-count')).toHaveText('1 / 1');
    await entrance.click();
    await still(page);
    expect(await nearest('.mdag-frame[data-search-current]')).toBe(1);

    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => (window as unknown as { editor: ReturnType<typeof mountEditor> }).editor.getSelection())).toEqual({ kind: 'group', id: 'desk' });
    await page.keyboard.press('Enter');
    const naming = page.locator('.mdag-editor-name-input[data-for="group"]');
    await expect(naming).toHaveValue('決済の窓口');
    await expect(naming).toBeFocused();
    expect(await nearest('.mdag-editor-name-input[data-for="group"]')).toBe(1);
});

test('GUI 編集で、検索の前から選んでいたグループの別の枠か、選んでいたノードを検索の間に押したら、Esc で閉じても、押したものを選んだまま @search', async ({ page }) => {
    await page.addScriptTag({ type: 'module', content: `import { mountEditor } from '/dist/editor.js'; window.mountEditor = mountEditor;` });
    await page.waitForFunction(() => 'mountEditor' in window);
    await page.evaluate(
        ({ figure, source }) => {
            const target = window as unknown as { mountEditor: typeof mountEditor; editor: ReturnType<typeof mountEditor> };
            target.editor = target.mountEditor(document.querySelector(figure) as HTMLElement, source, { injectStyle: false, mode: 'edit' });
        },
        { figure: FIGURE, source: SPLIT },
    );
    // 図を動かして見せている間は、ノードの位置が変わらないこまでも枠を毎こま作り直す。押してから離すまでに作り直しが挟まると
    // click が届かないので、ノードが止まったあと、枠の名前の要素が続けて同じものになるまで待つ
    const settled = async (): Promise<void> => {
        await still(page);
        await page.evaluate(async () => {
            const labels = (): Element[] => [...document.querySelectorAll('.mdag-frame-label')];
            for (let last = labels(), same = 0; same < 3; ) {
                await new Promise((done) => requestAnimationFrame(done));
                const now = labels();
                same = now.length === last.length && now.every((label, at) => label === last[at]) ? same + 1 : 0;
                last = now;
            }
        });
    };
    await settled();
    const selected = (): Promise<unknown> => page.evaluate(() => (window as unknown as { editor: ReturnType<typeof mountEditor> }).editor.getSelection());
    // 名前が上から何番目の枠か
    const label = async (at: number): Promise<{ x: number; y: number }> => {
        const boxes = await page.locator('.mdag-frame-label').evaluateAll((all) => all.map((element) => element.getBoundingClientRect()).map(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 })));
        return boxes.sort((a, b) => a.y - b.y)[at] as { x: number; y: number };
    };
    const press = async ({ x, y }: { x: number; y: number }): Promise<void> => {
        await page.mouse.click(x, y);
        await settled();
    };

    await press(await label(0));
    await page.keyboard.press(OPEN);
    await page.keyboard.type('決済');
    await expect(page.locator('.mdag-search-count')).toHaveText('1 / 1');
    await settled();
    await press(await label(1));
    await page.keyboard.press('Escape');
    expect(await selected()).toEqual({ kind: 'group', id: 'desk' });
    await page.keyboard.press('Enter');
    const naming = page.locator('.mdag-editor-name-input[data-for="group"]');
    await expect(naming).toBeFocused();
    const [box, upper, lower] = [await naming.boundingBox(), await label(0), await label(1)];
    const middle = (box?.y ?? Number.NaN) + (box?.height ?? Number.NaN) / 2;
    expect(Math.abs(middle - lower.y)).toBeLessThan(Math.abs(middle - upper.y));
    // 入力をやめ、選択も解く (枠の上に出るコンテキストメニューが、次に押すノードに重なる)
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    expect(await selected()).toEqual({ kind: 'none' });

    const sign = page.locator('.mdag-node', { hasText: '看板の発注' }).locator('.mdag-content');
    await sign.click();
    await page.keyboard.press(OPEN);
    await page.keyboard.type('決済');
    await still(page);
    // 続けて押すとダブルクリックになるので、間を空ける
    await page.waitForTimeout(600);
    await sign.click();
    await page.keyboard.press('Escape');
    expect(await selected()).toMatchObject({ kind: 'nodes', nodes: [{ refText: '看板の発注' }] });
});
