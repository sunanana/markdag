// 正しい Markdown のノードの読み方が、図と GUI 編集に出ることをブラウザで確かめる。
// - 名前のないノード (丸だけのノード) が増えないこと。1 行に印が 2 つ以上並ぶ項目と、見出しの下にリストやブロックが並ぶ形
// - `- 1. 設計` の形の項目を、足す・消す・動かす・名前を変える・タスクにする操作と、取り消し
// - タスクの状態の絵の場所: いちばん頭、番号のあと、最初の段落の頭、その段落の中の番号のあと
// - 項目の間に空行のある番号付きのリストが、空行のない形と同じ高さで、番号と名前が 1 行に出ること
// GUI 編集はビルドした配布物、閲覧と単体の HTML の組み立ては開発サーバの src/ を使う。先に npm run build と cargo build -p markdag-cli。
// 期待する原文は手で書く。見た目そのもの (色、余白) は見ない
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { Harness } from './harness';
import type { EditorOptions, MarkdagEditor } from '../src/editor';
import type { MarkdagDiagram, StandaloneDiagram } from '../src/index';

type ViewWindow = Window & { harness: Harness; diagram: MarkdagDiagram; standalone: StandaloneDiagram };
type EditorWindow = Window & { editorHarness: EditorHarness; editor: MarkdagEditor | null; changes: string[] };

interface Point {
    x: number;
    y: number;
}

const CLI = resolve('target/debug/markdag');
const NEW = '新しいノード';

test.beforeAll(() => {
    if (!existsSync(resolve('dist/editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

const keyed = (body: string): string => `---\nmarkdag:\n---\n\n${body}`;
const nodeSelector = (id: number): string => `#a .mdag-node[data-id="${id}"]`;

// ---- 閲覧の図 ----

async function openView(page: Page): Promise<void> {
    await page.goto('/e2e/harness.html');
    await page.waitForFunction(() => 'harness' in window);
}

async function render(page: Page, markdown: string): Promise<void> {
    await page.evaluate((source) => {
        const target = window as unknown as ViewWindow;
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        target.diagram?.destroy();
        target.diagram = target.harness.markdag.render(container, source, { animate: false });
    }, markdown);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
}

// 見えているノードの文字 (id の順)。文字のないノードは空の文字
const shownTexts = (page: Page): Promise<string[]> =>
    page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('#a .mdag-node')]
            .filter((node) => node.checkVisibility())
            .sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id))
            .map((node) => (node.querySelector('.mdag-content')?.textContent ?? '').replace(/\s+/g, ' ').trim()),
    );

// ノードの箱の高さ (id の順)。図の倍率は外す
const boxHeights = (page: Page): Promise<number[]> =>
    page.evaluate(() => {
        const scale = (window as unknown as ViewWindow).diagram.view.getTransform().k;
        return [...document.querySelectorAll<HTMLElement>('#a .mdag-node')]
            .sort((a, b) => Number(a.dataset.id) - Number(b.dataset.id))
            .map((node) => Math.round(((node.querySelector('.mdag-box')?.getBoundingClientRect().height ?? 0) / scale) * 10) / 10);
    });

// ---- GUI 編集の図 ----

async function openEditor(page: Page): Promise<void> {
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true }));
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
}

async function mount(page: Page, markdown: string): Promise<void> {
    await page.evaluate((markdown) => {
        const target = window as unknown as EditorWindow;
        target.editor?.destroy();
        target.changes = [];
        const container = document.getElementById('a');
        if (!container) throw new Error('#a がない');
        const options: EditorOptions = { mode: 'edit', animate: false, onChange: (next) => target.changes.push(next) };
        target.editor = target.editorHarness.editor.mountEditor(container, markdown, options);
    }, markdown);
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await settle(page);
}

// 「変わらない」を見る前と、描き直しのあとに、描画の数コマと少しの時間を待つ
async function settle(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))));
}

const getSource = (page: Page): Promise<string | undefined> => page.evaluate(() => (window as unknown as EditorWindow).editor?.getSource());

const selectedNames = (page: Page): Promise<string[]> =>
    page.evaluate(() => {
        const selection = (window as unknown as EditorWindow).editor?.getSelection();
        return selection?.kind === 'nodes' ? selection.nodes.map((node) => node.refText) : [];
    });

async function idOf(page: Page, name: string): Promise<number> {
    const ids = await page.evaluate((name) => {
        const nodes = (window as unknown as EditorWindow).editor?.view.getDocument()?.parsed.nodes ?? [];
        return nodes.filter((node) => node.refText === name).map((node) => node.id);
    }, name);
    if (ids.length !== 1) throw new Error(`名前「${name}」のノードが ${ids.length} 個ある`);
    return ids[0]!;
}

// 要素の中で、押すとその要素に届く点。text なら、絵を除いた文字の真ん中
async function pointIn(page: Page, selector: string, on: 'element' | 'text' = 'element'): Promise<Point> {
    const point = await page.evaluate(
        ({ selector, on }) => {
            const element = [...document.querySelectorAll(selector)].find((item) => item.checkVisibility());
            if (!element) return null;
            const rects: DOMRect[] = [];
            if (on === 'element') rects.push(element.getBoundingClientRect());
            else {
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                    if ((text.textContent ?? '').trim() === '' || text.parentElement?.closest('svg')) continue;
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    rects.push(range.getBoundingClientRect());
                }
            }
            for (const rect of rects) {
                for (const [fx, fy] of [[0.5, 0.5], [0.75, 0.5], [0.25, 0.5], [0.5, 0.25], [0.5, 0.75]] as const) {
                    const x = rect.left + rect.width * fx;
                    const y = rect.top + rect.height * fy;
                    const hit = document.elementFromPoint(x, y);
                    if (hit && element.contains(hit)) return { x, y };
                }
            }
            return null;
        },
        { selector, on },
    );
    if (!point) throw new Error(`押せる点がない: ${selector}`);
    return point;
}

async function pressAt(page: Page, point: Point): Promise<void> {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
}

async function select(page: Page, name: string): Promise<void> {
    await pressAt(page, await pointIn(page, `${nodeSelector(await idOf(page, name))} .mdag-content`, 'text'));
    await expect.poll(() => selectedNames(page)).toEqual([name]);
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + (to.x - from.x) * 0.3, from.y + (to.y - from.y) * 0.3, { steps: 6 });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
}

// 名前の入力の値 (開いていて、フォーカスがあるときだけ)
const nameInput = (page: Page): Promise<string | null> =>
    page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('#a .mdag-editor-name-input[data-for="node"]');
        return input !== null && input.checkVisibility() && document.activeElement === input ? input.value : null;
    });

// 操作のあとの原文を見てから、1 回の取り消しで元の原文に戻り、やり直しで同じ結果になることを見る
async function expectEditedAndUndone(page: Page, before: string, after: string): Promise<void> {
    await expect.poll(() => getSource(page)).toBe(after);
    await page.evaluate(() => document.getElementById('a')?.focus({ preventScroll: true }));
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await expect.poll(() => getSource(page), '取り消し').toBe(before);
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await expect.poll(() => getSource(page), 'やり直し').toBe(after);
}

// ---- 丸が出ない ----

test.describe('名前のないノード (丸だけのノード) が増えない', () => {
    for (const [name, body, texts] of [
        ['1 行に印が 2 つ並ぶ項目', '# 計画\n\n- 1. 設計\n  2. 実装\n- 3. 検証\n', ['計画', '1. 設計', '2. 実装', '3. 検証']],
        ['印だけの行の下のリスト', '# 計画\n\n- 甲\n-\n  - 乙\n', ['計画', '甲', '乙']],
        ['印が 3 つ並ぶ項目', '# 計画\n\n- - - 甲\n', ['計画', '甲']],
        ['見出しの下に、種類の違うリストが 2 つ', '# 計画\n\n- 赤\n\n1. 一号\n', ['計画', '赤', '1. 一号']],
        ['リストのあとに小見出し', '# 計画\n\n- 赤\n\n## 作る\n\n- 青\n', ['計画', '赤', '作る', '青']],
        ['2 行目に名前がある項目', '# 計画\n\n-\n  設計\n', ['計画', '設計']],
    ] as const) {
        test(name, async ({ page }) => {
            await openView(page);
            for (const markdown of [body, keyed(body)]) {
                await render(page, markdown);
                expect(await shownTexts(page), markdown).toEqual(texts);
            }
        });
    }
});

// ---- `- 1. 設計` の編集 ----

test.describe('1 行に印が 2 つ並ぶ項目 (- 1. 設計) の編集', () => {
    const DOC = keyed('# 計画\n\n- 1. 設計\n  2. 実装\n- 3. 検証\n\n## 後\n\n- 片付け\n');
    const after = (list: string, tail = ''): string => keyed(`# 計画\n\n${list}\n## 後\n\n- 片付け\n${tail}`);

    test('@editor ⌘Enter で下に足し、Tab で子を足す', async ({ page }) => {
        await openEditor(page);
        for (const [key, list, added] of [
            ['Meta+Enter', `- 1. 設計\n  2. ${NEW}\n  3. 実装\n- 3. 検証\n`, `2. ${NEW}`],
            ['Tab', `- 1. 設計\n     - ${NEW}\n  2. 実装\n- 3. 検証\n`, NEW],
        ] as const) {
            await mount(page, DOC);
            await select(page, '1. 設計');
            await page.keyboard.press(key);
            await expect.poll(() => nameInput(page), key).toBe(NEW);
            await page.keyboard.press('Enter');
            await expect.poll(() => selectedNames(page), key).toEqual([added]);
            await expectEditedAndUndone(page, DOC, after(list));
        }
    });

    test('@editor Delete で消しても、同じ行の外側の印の下の項目は残る', async ({ page }) => {
        await openEditor(page);
        await mount(page, DOC);
        await select(page, '1. 設計');
        await page.keyboard.press('Delete');
        await expectEditedAndUndone(page, DOC, after('- 1. 実装\n- 3. 検証\n'));
    });

    test('@editor ほかの見出しへドラッグすると、項目だけが移る', async ({ page }) => {
        await openEditor(page);
        await mount(page, DOC);
        const from = await pointIn(page, `${nodeSelector(await idOf(page, '1. 設計'))} .mdag-content`, 'text');
        await drag(page, from, await pointIn(page, `${nodeSelector(await idOf(page, '後'))} .mdag-box`));
        await expect.poll(() => selectedNames(page)).toEqual(['設計']);
        await expectEditedAndUndone(page, DOC, after('- 1. 実装\n- 3. 検証\n', '- 設計\n'));
    });

    test('@editor X でタスクにし、絵を押すと状態が進む', async ({ page }) => {
        await openEditor(page);
        await mount(page, DOC);
        await select(page, '1. 設計');
        await page.keyboard.press('x');
        const task = after('- 1. [ ] 設計\n  2. 実装\n- 3. 検証\n');
        await expectEditedAndUndone(page, DOC, task);
        await pressAt(page, await pointIn(page, `${nodeSelector(await idOf(page, '1. 設計'))} .mdag-content svg`));
        await expectEditedAndUndone(page, task, task.replace('[ ]', '[x]'));
    });

    test('@editor 名前を変えても、番号と外側の印は残る', async ({ page }) => {
        await openEditor(page);
        await mount(page, DOC);
        await select(page, '1. 設計');
        await page.keyboard.press('Enter');
        await expect.poll(() => nameInput(page)).toBe('設計');
        await page.keyboard.press('ControlOrMeta+KeyA');
        await page.keyboard.type('企画');
        await page.keyboard.press('Enter');
        await expectEditedAndUndone(page, DOC, after('- 1. 企画\n  2. 実装\n- 3. 検証\n'));
    });

    test('@editor どの項目からも、Shift+Tab で見出しの名前の入力へ移る', async ({ page }) => {
        await openEditor(page);
        await mount(page, DOC);
        for (const name of ['1. 設計', '2. 実装', '3. 検証']) {
            await select(page, name);
            await page.keyboard.press('Shift+Tab');
            await expect.poll(() => nameInput(page), name).toBe('計画');
            expect(await selectedNames(page), name).toEqual(['計画']);
            await page.keyboard.press('Escape');
        }
        expect(await getSource(page)).toBe(DOC);
    });

    test('@editor 印だけの見出し (## %g) を項目へ動かすと、名前のない丸を残さず、1 回の取り消しで戻る', async ({ page }) => {
        const head = '---\nmarkdag:\n    groups:\n        g:\n            label: 組\n---\n\n# 計画\n\n';
        const before = `${head}## %g\n\n- 甲\n\n## 後\n\n- 片付け\n`;
        await openEditor(page);
        await mount(page, before);
        const from = await pointIn(page, `${nodeSelector(await idOf(page, ''))} .mdag-box`);
        await drag(page, from, await pointIn(page, `${nodeSelector(await idOf(page, '片付け'))} .mdag-box`));
        await expect.poll(() => shownTexts(page)).toEqual(['計画', '後', '片付け', '甲']);
        await expectEditedAndUndone(page, before, `${head}## 後\n\n- 片付け\n    - %g\n\n      - 甲\n`);
    });

    test('@editor 題だけの文書に足すと、題と同じ名前の見出しの下に入り、1 回の取り消しで題だけに戻る', async ({ page }) => {
        const doc = '---\ntitle: 計画\n---\n';
        await openEditor(page);
        await mount(page, doc);
        await select(page, '計画');
        await page.keyboard.press('Tab');
        await expect.poll(() => nameInput(page)).toBe(NEW);
        await page.keyboard.press('Enter');
        await expect.poll(() => selectedNames(page)).toEqual([NEW]);
        await expectEditedAndUndone(page, doc, `${doc}# 計画\n\n## ${NEW}\n`);
    });

    test('@editor ほかの項目のリンクが使う参照の定義は、書いてある項目を消しても残り、1 回の取り消しで戻る', async ({ page }) => {
        const doc = keyed('# R\n\n- 資料\n\n  [r]: https://example.com/a\n\n- [設計][r] を読む\n');
        await openEditor(page);
        await mount(page, doc);
        await select(page, '資料');
        await page.keyboard.press('Delete');
        await expectEditedAndUndone(page, doc, keyed('# R\n\n[r]: https://example.com/a\n\n- [設計][r] を読む\n'));
        await expect(page.locator('#a .mdag-node a')).toHaveAttribute('href', 'https://example.com/a');
    });

    test('@editor 続きの段落を持つ項目を、小見出しのある見出しへ落とすと、最初の小見出しの前に入り、選ばれたまま見える所に残る', async ({ page }) => {
        const before = keyed('# 計画\n\n- 仕様\n\n  続きの段落\n\n## 作る\n\n### 画面\n\n- 一覧\n\n### 裏側\n\n- 保存\n');
        const moved = keyed('# 計画\n\n## 作る\n\n- 仕様\n\n  続きの段落\n\n### 画面\n\n- 一覧\n\n### 裏側\n\n- 保存\n');
        await openEditor(page);
        await mount(page, before);
        const from = await pointIn(page, `${nodeSelector(await idOf(page, '仕様'))} .mdag-content`, 'text');
        await drag(page, from, await pointIn(page, `${nodeSelector(await idOf(page, '作る'))} .mdag-box`));
        await expect.poll(() => getSource(page)).toBe(moved);
        await expect.poll(() => selectedNames(page)).toEqual(['仕様']);
        await settle(page);
        const inside = await page.evaluate((selector) => {
            const area = document.getElementById('a')?.getBoundingClientRect();
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return area !== undefined && box !== undefined && box.left >= area.left && box.top >= area.top && box.right <= area.right && box.bottom <= area.bottom;
        }, `${nodeSelector(await idOf(page, '仕様'))} .mdag-box`);
        expect(inside, '動かしたノードが図の領域の中にある').toBe(true);
        await expectEditedAndUndone(page, before, moved);
    });
});

// ---- タスクの状態の絵の場所 ----

// 絵の場所の 4 つの形と見出し。[名前, 本文, 絵を押したあとの本文]
const ICON_PLACES = [
    ['いちばん頭', '- [ ] 設計\n- 他\n', '- [x] 設計\n- 他\n'],
    ['番号のあと', '1. [ ] 設計\n2. 他\n', '1. [x] 設計\n2. 他\n'],
    ['最初の段落の頭', '- [ ] 設計\n\n- 他\n', '- [x] 設計\n\n- 他\n'],
    ['最初の段落の中の番号のあと', '1. [ ] 設計\n\n2. 他\n', '1. [x] 設計\n\n2. 他\n'],
    ['見出し', '## [ ] 設計\n\n- 他\n', '## [x] 設計\n\n- 他\n'],
] as const;

const cursorOf = (page: Page, selector: string): Promise<string | undefined> =>
    page.evaluate((selector) => {
        const element = document.querySelector(selector);
        return element ? getComputedStyle(element).cursor : undefined;
    }, selector);

test.describe('タスクの状態の絵の場所', () => {
    for (const [name, before, after] of ICON_PLACES) {
        test(`@editor 編集モードで、絵 (${name}) だけが指の形になり、押すと状態が替わる。文字を押しても替わらない`, async ({ page }) => {
            const doc = keyed(`# R\n\n${before}`);
            await openEditor(page);
            await mount(page, doc);
            const content = `${nodeSelector(2)} .mdag-content`;
            expect(await cursorOf(page, `${content} svg`)).toBe('pointer');
            expect(await cursorOf(page, content)).toBe('auto');
            await pressAt(page, await pointIn(page, content, 'text'));
            await settle(page);
            expect(await getSource(page)).toBe(doc);
            await page.keyboard.press('Escape');

            await pressAt(page, await pointIn(page, `${content} svg`));
            await expect.poll(() => getSource(page)).toBe(keyed(`# R\n\n${after}`));
            await expect(page.locator(nodeSelector(2))).toHaveAttribute('data-task', 'done');
        });
    }

    test('ノードの中の HTML のチェックボックスの入り切りは、そのノードのタスクを切り替えても残る', async ({ page }) => {
        await openView(page);
        for (const [name, list] of [
            ['いちばん頭', '- [ ] 設計\n  <div><input type="checkbox"> x</div>\n- 他\n'],
            ['番号のあと', '1. [ ] 設計\n   <div><input type="checkbox"> x</div>\n2. 他\n'],
            ['最初の段落の頭', '- [ ] 設計\n  <div><input type="checkbox"> x</div>\n\n- 他\n'],
            ['最初の段落の中の番号のあと', '1. [ ] 設計\n   <div><input type="checkbox"> x</div>\n\n2. 他\n'],
        ] as const) {
            await render(page, keyed(`# R\n\n${list}`));
            const box = page.locator(`${nodeSelector(2)} input[type="checkbox"]`);
            await box.click();
            await expect(box, name).toBeChecked();
            for (const state of ['done', 'todo']) {
                await pressAt(page, await pointIn(page, `${nodeSelector(2)} .mdag-content svg`));
                await expect(page.locator(nodeSelector(2)), name).toHaveAttribute('data-task', state);
                await expect(box, `${name} ${state}`).toBeChecked();
            }
        }
    });

    test('@editor 絵と同じ段落に HTML のチェックボックスがあっても、絵を押すとタスクだけが、チェックボックスを押すとそちらだけが替わる', async ({ page }) => {
        const doc = keyed('# R\n\n- [ ] A\n  <input type="checkbox"> X\n\n- B\n');
        const node = page.locator(nodeSelector(2));
        const box = page.locator(`${nodeSelector(2)} input[type="checkbox"]`);
        const icon = `${nodeSelector(2)} .mdag-content svg`;
        await openView(page);
        await render(page, doc);
        await pressAt(page, await pointIn(page, icon));
        await expect(node).toHaveAttribute('data-task', 'done');
        await expect(box).not.toBeChecked();
        await box.click();
        await expect(box).toBeChecked();
        await expect(node).toHaveAttribute('data-task', 'done');

        await openEditor(page);
        await mount(page, doc);
        await pressAt(page, await pointIn(page, `${nodeSelector(2)} input[type="checkbox"]`));
        await expect(box).toBeChecked();
        await settle(page);
        expect(await getSource(page)).toBe(doc);
        await pressAt(page, await pointIn(page, icon));
        await expect.poll(() => getSource(page)).toBe(doc.replace('[ ]', '[x]'));
        await expect(box).toBeChecked();
    });

    test('単体の HTML では、解析の結果だけを渡しても、原文だけを渡しても、押すと絵が替わる', async ({ page }) => {
        await openView(page);
        for (const [name, before] of ICON_PLACES) {
            for (const [mark, next, state] of [
                ['[ ]', '[/]', 'doing'],
                ['[/]', '[x]', 'done'],
            ] as const) {
                for (const given of ['parsed', 'source'] as const) {
                    const markdown = `---\nmarkdag:\n    tasks:\n        cycle: [' ', '/', 'x']\n---\n\n# R\n\n${before.replace('[ ]', mark)}`;
                    // 進んだあとの絵は、その状態で書いた文書の絵と同じ
                    const icons = await page.evaluate(
                        async ({ markdown, given, mark, next }) => {
                            const target = window as unknown as ViewWindow;
                            const { core } = target.harness;
                            const container = document.getElementById('a');
                            if (!container) throw new Error('#a がない');
                            target.standalone?.destroy();
                            const data = given === 'parsed' ? { parsed: core.parseDocument(markdown) } : { source: markdown };
                            target.standalone = await core.mountStandalone(container, { ...data, tasks: 'scratch', view: { animate: false } });
                            const written = core.parseDocument(markdown.replace(mark, next)).nodes[1]?.html ?? '';
                            // 図の中の絵と比べられるよう、要素にしてから文字に戻す
                            const drawn = document.createElement('div');
                            drawn.innerHTML = written;
                            return { before: document.querySelector('#a .mdag-node[data-id="2"] .mdag-content svg')?.outerHTML, next: drawn.querySelector('svg')?.outerHTML };
                        },
                        { markdown, given, mark, next },
                    );
                    const label = `${name} ${state} ${given}`;
                    expect(icons.next, label).toContain('<svg');
                    expect(icons.before, label).not.toBe(icons.next);
                    await pressAt(page, await pointIn(page, `${nodeSelector(2)} .mdag-content`, 'text'));
                    await expect(page.locator(nodeSelector(2)), label).toHaveAttribute('data-task', state);
                    expect(await page.evaluate(() => document.querySelector('#a .mdag-node[data-id="2"] .mdag-content svg')?.outerHTML), label).toBe(icons.next);
                }
            }
        }
    });
});

// ---- 項目の間に空行のある番号付きのリスト ----

test.describe('項目の間に空行のある番号付きのリスト', () => {
    test('番号と名前が 1 行に出て、箱の高さが空行のない形と同じになる', async ({ page }) => {
        await openView(page);
        // [名前, 空行のある形, 高さを比べる形]。続きの段落は空行のない形がないので、番号のないリストと比べる
        for (const [name, loose, same] of [
            ['短い名前', '1. 設計\n\n2. 実装\n', '1. 設計\n2. 実装\n'],
            ['続きの段落', '1. 設計\n\n   続き\n\n2. 実装\n', '- 設計\n\n  続き\n\n- 実装\n'],
            ['詳細', '1. 設計\n   > 注\n\n2. 実装\n', '1. 設計\n   > 注\n2. 実装\n'],
            ['子', '1. 設計\n   - 子\n\n2. 実装\n', '1. 設計\n   - 子\n2. 実装\n'],
            ['記号', '1. [ ] 設計\n\n2. [x] 実装\n', '1. [ ] 設計\n2. [x] 実装\n'],
        ] as const) {
            for (const wrap of [keyed, (body: string) => body]) {
                await render(page, wrap(`# R\n\n${loose}`));
                const [heights, texts] = [await boxHeights(page), await shownTexts(page)];
                expect(texts[1], name).toMatch(/^1\. ?設計/);
                await render(page, wrap(`# R\n\n${same}`));
                expect(heights, name).toEqual(await boxHeights(page));
                expect(Math.min(...heights), name).toBeGreaterThan(0);
            }
        }
    });

    test('@editor 図の上で名前を変えても、番号と空行は原文に残る', async ({ page }) => {
        const before = keyed('# R\n\n1. 設計\n\n2. 実装\n\n   続き\n');
        await openEditor(page);
        await mount(page, before);
        await select(page, '1. 設計');
        await page.keyboard.press('Enter');
        await expect.poll(() => nameInput(page)).toBe('設計');
        await page.keyboard.press('ControlOrMeta+KeyA');
        await page.keyboard.type('企画');
        await page.keyboard.press('Enter');
        await expectEditedAndUndone(page, before, before.replace('設計', '企画'));
    });

    test('CLI で書き出した HTML でも、番号と名前が 1 行に出る', async ({ page }) => {
        if (!existsSync(CLI)) throw new Error('target/debug/markdag がない (npm run build のあとに cargo build -p markdag-cli を実行する)');
        const source = test.info().outputPath('input.md');
        const html = test.info().outputPath('out.html');
        writeFileSync(source, keyed('# R\n\n1. 設計\n\n2. [ ] 実装\n\n   > 注\n'));
        execFileSync(CLI, ['html', source, '-o', html]);
        await page.goto(pathToFileURL(html).href);
        await expect(page.locator('.mdag-node[data-id="3"]')).toBeVisible();
        const lines = await page.evaluate(() =>
            ['2', '3'].map((id) => {
                const content = document.querySelector(`.mdag-node[data-id="${id}"] .mdag-content`);
                if (!content) throw new Error(`ノード ${id} がない`);
                const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
                const middles: number[] = [];
                for (let text = walker.nextNode(); text; text = walker.nextNode()) {
                    if ((text.textContent ?? '').trim() === '' || text.parentElement?.closest('svg, .mdag-details')) continue;
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    for (const rect of range.getClientRects()) middles.push(rect.top + rect.height / 2);
                }
                return { text: (content.querySelector('p')?.textContent ?? '').replace(/\s+/g, ' ').trim(), spread: Math.max(...middles) - Math.min(...middles) };
            }),
        );
        expect(lines.map((line) => line.text)).toEqual(['1. 設計', '2. 実装']);
        for (const line of lines) expect(line.spread, line.text).toBeLessThan(2);
    });
});
