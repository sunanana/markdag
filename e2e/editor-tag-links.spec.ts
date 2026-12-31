// タグのパネルで、リンクの付いた値と、値を 2 つ以上持つタグを直す操作を、ビルドした配布物の markdag/editor で確かめる。
// 値の欄に書いたとおりの形が出ること、決めたあとの原文の全文、onChange の回数、付いているタグの行、付け外しの一覧と最近使ったタグの行、通知の文を見る。
// 1 つの文字の値だけを持つタグの操作は、タグのパネルの全体を見るテストが受け持つ
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type PanelWindow = Window & { editorHarness: EditorHarness; editor?: MarkdagEditor; changes: string[] };

const LINK = '[1281@mbp](ter://tagid/1281)';

// 図のノードは # R が 1、項目が 2 から
const docOf = (...items: string[]): string => ['---', 'markdag:', '    legend: { display: [] }', '    editor: { mode: edit }', '---', '# R', '', ...items, ''].join('\n');

test.beforeAll(() => {
    if (!existsSync(resolve('dist', 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

async function mount(page: Page, source: string): Promise<void> {
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate((source) => {
        const target = window as unknown as PanelWindow;
        target.changes = [];
        const container = document.querySelector<HTMLElement>('#a');
        if (!container) throw new Error('#a がない');
        target.editor = target.editorHarness.editor.mountEditor(container, source, { animate: false, onChange: (next) => void target.changes.push(next) });
    }, source);
    await page.locator('#a .mdag-editor-tool[data-tool="select"]').click();
}

// 置き直しが落ち着くまで、描画の数コマを待つ
const settle = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60)))));

// 要素の真ん中を押す (図の領域はスクロールを戻すので、座標で押す)
async function pressAt(page: Page, selector: string, index = 0): Promise<void> {
    await settle(page);
    const box = await page.locator(selector).nth(index).boundingBox();
    if (!box) throw new Error(`見えていない: ${selector} の ${index}`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

// ノードの題を押す。選んだノードの操作の帯が隣のノードに重なるので、題が表に出ている点を探す
async function pressNode(page: Page, id: number): Promise<void> {
    await settle(page);
    const point = await page.locator(`#a .mdag-node[data-id="${id}"] .mdag-content`).evaluate((content) => {
        const { left, right, top, bottom } = content.getBoundingClientRect();
        for (let y = top + 1; y < bottom; y += 2) for (let x = left + 1; x < right; x += 2) if (content.contains(document.elementFromPoint(x, y))) return { x, y };
        return null;
    });
    if (point === null) throw new Error(`題が表に出ていない: ${id}`);
    await page.mouse.click(point.x, point.y);
}

async function selectNodes(page: Page, ids: number[]): Promise<void> {
    for (const [index, id] of ids.entries()) {
        if (index > 0) await page.keyboard.down('Shift');
        await pressNode(page, id);
        if (index > 0) await page.keyboard.up('Shift');
    }
    await expect.poll(() => page.locator('#a .mdag-node[data-selected]').evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('data-id'))).sort())).toEqual(ids);
}

const PANEL = '#a .mdag-editor-tag-panel';
const ROW = `${PANEL} .mdag-editor-tag-row`;

async function openAdd(page: Page, ids: number[]): Promise<void> {
    await selectNodes(page, ids);
    await page.keyboard.press('t');
    await expect(page.locator(`${PANEL}[data-panel="add"]`)).toBeVisible();
}

async function openSelect(page: Page, ids: number[]): Promise<void> {
    await selectNodes(page, ids);
    await pressAt(page, '#a .mdag-editor-bar-button[data-command="tag-select"]');
    await expect(page.locator(`${PANEL}[data-panel="select"]`)).toBeVisible();
}

const closePanel = async (page: Page): Promise<void> => {
    await page.keyboard.press('Escape');
    await expect(page.locator(PANEL)).toHaveCount(0);
};

const rowTexts = (page: Page): Promise<string[]> => page.locator(`${ROW} .mdag-editor-tag-pick`).allTextContents();
const editRow = (page: Page, index: number): Promise<void> => pressAt(page, `${ROW} .mdag-editor-tag-pick`, index);
const removeRow = (page: Page, index: number): Promise<void> => pressAt(page, `${ROW} .mdag-editor-tag-remove`, index);

const keyField = (page: Page) => page.locator(`${PANEL} [data-field="key"]`);
const valueField = (page: Page) => page.locator(`${PANEL} [data-field="value"]`);

async function submit(page: Page, value?: string, key?: string): Promise<void> {
    if (key !== undefined) await keyField(page).fill(key);
    if (value !== undefined) await valueField(page).fill(value);
    await valueField(page).press('Enter');
}

const sourceOf = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as PanelWindow).editor?.getSource() ?? '');
const changeCount = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as PanelWindow).changes.length);

async function expectSource(page: Page, ...items: string[]): Promise<void> {
    await expect.poll(() => sourceOf(page)).toBe(docOf(...items));
}

const expectNotice = (page: Page, text: string): Promise<void> => expect(page.locator('#a .mdag-editor-snackbar')).toHaveText(text);

// 新規の入力 (キーと値が空) に戻っている
async function expectFresh(page: Page): Promise<void> {
    await expect(page.locator(`${PANEL} [data-action="add"]`)).toBeVisible();
    await expect(keyField(page)).toHaveValue('');
    await expect(valueField(page)).toHaveValue('');
}

test.describe('値の欄', () => {
    for (const [name, value, field, row] of [
        ['[表示](URL) と書いた値', LINK, LINK, '#tagid:1281@mbp'],
        ['題のある [表示](URL)', '[PR 12](https://a.b/12 "題")', '[PR 12](https://a.b/12 "題")', '#tagid:PR 12'],
        ['URL の値', 'https://a.b/c', 'https://a.b/c', '#tagid:https://a.b/c'],
        ['囲んだ URL の値', '"https://a.b/c,d"', 'https://a.b/c,d', '#tagid:"https://a.b/c,d"'],
        ['リンクに見える文字の値', '"[a](https://a.b)"', '"[a](https://a.b)"', '#tagid:[a](https://a.b)'],
    ] as const) {
        test(`@editor ${name}: 書いたとおりの形が欄に出て、何も変えずに決めると原文が変わらない`, async ({ page }) => {
            const item = `- ノード #x:1 #tagid:${value} #y:2`;
            await mount(page, docOf(item));
            await openAdd(page, [2]);
            expect(await rowTexts(page)).toEqual(['#x:1', row, '#y:2']);
            await editRow(page, 1);
            await expect(keyField(page)).toHaveValue('tagid');
            await expect(valueField(page)).toHaveValue(field);
            await submit(page);
            await expectFresh(page);
            await expectSource(page, item);
            expect(await changeCount(page)).toBe(0);
        });
    }

    test('@editor URL だけ、表示だけを直せる。[表示](URL) をやめて文字にもできる', async ({ page }) => {
        await mount(page, docOf(`- ノード #tagid:${LINK} #y:2`));
        await openAdd(page, [2]);
        await editRow(page, 0);
        await submit(page, '[1281@mbp](ter://tagid/99)');
        await expectSource(page, '- ノード #tagid:[1281@mbp](ter://tagid/99) #y:2');
        await expect(page.locator('#a .mdag-node[data-id="2"] a')).toHaveAttribute('href', 'ter://tagid/99');
        await editRow(page, 0);
        await submit(page, '[99@mbp](ter://tagid/99)');
        await expectSource(page, '- ノード #tagid:[99@mbp](ter://tagid/99) #y:2');
        await expectNotice(page, '「ノード」に #tagid:99@mbp を付けました');
        await editRow(page, 0);
        await submit(page, '99@mbp');
        await expectSource(page, '- ノード #tagid:99@mbp #y:2');
        await expect(page.locator('#a .mdag-node[data-id="2"] a')).toHaveCount(0);
    });

    test('@editor ノードの中のタグのキーの所を押すと、書いたとおりの形で編集が開く', async ({ page }) => {
        await mount(page, docOf(`- ノード #tagid:${LINK}`));
        await settle(page);
        const point = await page.locator('#a .mdag-node[data-id="2"] .mdag-tag').evaluate((tag) => {
            const range = document.createRange();
            const text = tag.firstChild as Text;
            range.setStart(text, 1);
            range.setEnd(text, 5);
            const { left, top, width, height } = range.getBoundingClientRect();
            return { x: left + width / 2, y: top + height / 2 };
        });
        await page.mouse.click(point.x, point.y);
        await expect(valueField(page)).toHaveValue(LINK);
        await expect(page.locator(`${ROW}[data-editing]`)).toHaveCount(1);
    });

    test('@editor 断られたら、入れた字が欄に残る', async ({ page }) => {
        const item = `- ノード #tagid:${LINK}`;
        await mount(page, docOf(item));
        await openAdd(page, [2]);
        await editRow(page, 0);
        await submit(page, '[a](https://a.b)', '#');
        await expect(page.locator('#a .mdag-editor-snackbar[data-kind="error"]')).toBeVisible();
        await expect(keyField(page)).toHaveValue('#');
        await expect(valueField(page)).toHaveValue('[a](https://a.b)');
        await expect(page.locator(`${PANEL} [data-action="update"]`)).toBeVisible();
        await expectSource(page, item);
    });
});

test.describe('値を 2 つ以上持つタグ', () => {
    test('@editor 1 つを直しても、ほかの値とそのリンクが残る', async ({ page }) => {
        await mount(page, docOf('- リンク #owner:[alice](https://a.b/x),bob', '- 文字 #owner:alice,bob'));
        await openAdd(page, [2]);
        expect(await rowTexts(page)).toEqual(['#owner:alice', '#owner:bob']);
        await editRow(page, 1);
        await submit(page, 'carol');
        await expectSource(page, '- リンク #owner:[alice](https://a.b/x),carol', '- 文字 #owner:alice,bob');
        await closePanel(page);
        await openAdd(page, [3]);
        await editRow(page, 1);
        await submit(page, 'carol');
        await expectSource(page, '- リンク #owner:[alice](https://a.b/x),carol', '- 文字 #owner:alice,carol');
    });

    test('@editor × は押した行の値だけを外す。値が 1 つならタグごと外れる', async ({ page }) => {
        await mount(page, docOf('- リンク #owner:[alice](https://a.b/x),bob', '- 文字 #owner:alice,bob', '- 2 回 #owner:bob #owner:alice'));
        await openAdd(page, [2]);
        await expect(page.locator(`${ROW} .mdag-editor-tag-remove`).first()).toHaveAttribute('title', 'このタグを、選んだノードから外す (同じキーのほかの値は残る)');
        await removeRow(page, 1);
        await expectSource(page, '- リンク #owner:[alice](https://a.b/x)', '- 文字 #owner:alice,bob', '- 2 回 #owner:bob #owner:alice');
        await expectNotice(page, '「リンク」から #owner:bob を外しました');
        await removeRow(page, 0);
        await expectSource(page, '- リンク', '- 文字 #owner:alice,bob', '- 2 回 #owner:bob #owner:alice');
        await expectNotice(page, '「リンク」から #owner:alice を外しました');
        await closePanel(page);
        await openAdd(page, [3]);
        await removeRow(page, 1);
        await expectSource(page, '- リンク', '- 文字 #owner:alice', '- 2 回 #owner:bob #owner:alice');
        await closePanel(page);
        await openAdd(page, [4]);
        expect(await rowTexts(page)).toEqual(['#owner:bob', '#owner:alice']);
        await removeRow(page, 1);
        await expectSource(page, '- リンク', '- 文字 #owner:alice', '- 2 回 #owner:bob');
    });

    test('@editor 編集している行を × で外すと新規の入力に戻る。同じキーのほかの値を外したときは、入れた字が残る', async ({ page }) => {
        await mount(page, docOf('- ノード #owner:alice,bob,carol'));
        await openAdd(page, [2]);
        await editRow(page, 1);
        await valueField(page).fill('bo');
        await removeRow(page, 0);
        await expectSource(page, '- ノード #owner:bob,carol');
        await expect(valueField(page)).toHaveValue('bo');
        await expect(page.locator(`${ROW}[data-editing] .mdag-editor-tag-pick`)).toHaveText('#owner:bob');
        await removeRow(page, 0);
        await expectSource(page, '- ノード #owner:carol');
        await expectFresh(page);
    });

    test('@editor 値を消すと外した値を通知し、最近使ったタグは残ったキーになる。値だけを外したノードしかなければ、最近使ったタグは変わらない', async ({ page }) => {
        await mount(page, docOf('- ひとつ #owner:bob', '- ふたつ #owner:alice,bob', '- ほか #owner:x,y', '- 空'));
        await openAdd(page, [4]);
        await editRow(page, 0);
        await submit(page, '');
        await expectSource(page, '- ひとつ #owner:bob', '- ふたつ #owner:alice,bob', '- ほか #owner:y', '- 空');
        await expectNotice(page, '「ほか」から #owner:x を外しました');
        await closePanel(page);
        await openSelect(page, [5]);
        await expect(page.locator(`${PANEL} .mdag-editor-tag-caption`)).toHaveText(['登録されているタグ']);
        await closePanel(page);
        await openAdd(page, [2, 3]);
        expect(await rowTexts(page)).toEqual(['#owner:bob', '#owner:alice']);
        await editRow(page, 0);
        await submit(page, '');
        await expectSource(page, '- ひとつ #owner', '- ふたつ #owner:alice', '- ほか #owner:y', '- 空');
        await expectNotice(page, '選んだ 2 個のノードから #owner:bob を外しました');
        await closePanel(page);
        await openSelect(page, [5]);
        await expect(page.locator(`${PANEL} .mdag-editor-tag-caption`)).toHaveText(['最近使ったタグ', '登録されているタグ']);
        expect((await rowTexts(page))[0]).toBe('#owner');
    });
});

test.describe('値のないタグと、同じキーの値', () => {
    test('@editor 値のない行の × は、そのキーに値のあるノードを変えない。直すときも、値のないノードだけを直す', async ({ page }) => {
        await mount(page, docOf('- Foo #k', '- Z #k #m:v #k:[a](u)'));
        await openAdd(page, [2, 3]);
        expect(await rowTexts(page)).toEqual(['#k', '#k:a', '#m:v']);
        await editRow(page, 0);
        await submit(page, 'b');
        await expectSource(page, '- Foo #k:b', '- Z #k #m:v #k:[a](u)');
        await mount(page, docOf('- Foo #k', '- Z #k #m:v #k:[a](u)'));
        await openAdd(page, [2, 3]);
        await removeRow(page, 0);
        await expectSource(page, '- Foo', '- Z #k #m:v #k:[a](u)');
        await expectNotice(page, '選んだ 2 個のノードから #k を外しました');
        expect(await rowTexts(page)).toEqual(['#k:a', '#m:v']);
    });

    test('@editor 値を渡さずに付けても値のないタグが残らなければ、最近使ったタグに入れない', async ({ page }) => {
        await mount(page, docOf('- Foo #k:a #k:[b](u)', '- 空'));
        await openAdd(page, [2]);
        await submit(page, '', 'k');
        await expectSource(page, '- Foo #k #k:[b](u)', '- 空');
        await expectNotice(page, '「Foo」に #k を付けました');
        expect(await rowTexts(page)).toEqual(['#k:b']);
        await closePanel(page);
        await openSelect(page, [3]);
        await expect(page.locator(`${PANEL} .mdag-editor-tag-caption`)).toHaveText(['登録されているタグ']);
        await closePanel(page);
        await openAdd(page, [3]);
        await submit(page, '', 'k');
        await expectSource(page, '- Foo #k #k:[b](u)', '- 空 #k');
        await closePanel(page);
        await openSelect(page, [3]);
        await expect(page.locator(`${PANEL} .mdag-editor-tag-caption`)).toHaveText(['最近使ったタグ', '登録されているタグ']);
    });
});

test.describe('同じ表示で、リンク先の違うタグ', () => {
    const A = '[PR](https://a.b/1)';
    const B = '[PR](https://a.b/2)';

    test('@editor 2 つのノードを選んでも行が分かれ、直すのも外すのも、押した行のリンクを持つノードだけ', async ({ page }) => {
        await mount(page, docOf(`- 一 #pr:${A}`, `- 二 #pr:${B}`));
        await openAdd(page, [2, 3]);
        expect(await rowTexts(page)).toEqual(['#pr:PR', '#pr:PR']);
        const titles = await page.locator(`${ROW} .mdag-editor-tag-pick`).evaluateAll((rows) => rows.map((row) => row.getAttribute('title') ?? ''));
        expect(titles.map((title) => title.split('\n')[0])).toEqual([`#pr:${A}`, `#pr:${B}`]);
        await editRow(page, 1);
        await expect(valueField(page)).toHaveValue(B);
        await expect(page.locator(ROW).nth(0)).not.toHaveAttribute('data-editing');
        await expect(page.locator(ROW).nth(1)).toHaveAttribute('data-editing');
        await submit(page, '[PR](https://a.b/3)');
        await expectSource(page, `- 一 #pr:${A}`, '- 二 #pr:[PR](https://a.b/3)');
        // 直したノードだけを選び直すので、パネルは閉じる
        await expect(page.locator(PANEL)).toHaveCount(0);
        await openAdd(page, [2, 3]);
        await removeRow(page, 0);
        await expectSource(page, '- 一', '- 二 #pr:[PR](https://a.b/3)');
        expect(await rowTexts(page)).toEqual(['#pr:PR']);
    });

    test('@editor 付け外しの一覧で外してもう 1 度押すと、ほかのノードに同じ表示のタグがあっても、外したリンクが付く', async ({ page }) => {
        await mount(page, docOf(`- 一 #pr:${A}`, `- 二 #pr:${B}`));
        await openSelect(page, [2]);
        await editRow(page, 0);
        await expectSource(page, '- 一', `- 二 #pr:${B}`);
        await editRow(page, 0);
        await expectSource(page, `- 一 #pr:${A}`, `- 二 #pr:${B}`);
    });

    test('@editor 付け外しの一覧と最近使ったタグでは、押した行のリンク先が付く', async ({ page }) => {
        await mount(page, docOf(`- 一 #pr:${A}`, '- 二', '- 三'));
        await openAdd(page, [3]);
        await submit(page, B, 'pr');
        await expectSource(page, `- 一 #pr:${A}`, `- 二 #pr:${B}`, '- 三');
        await closePanel(page);
        await openSelect(page, [4]);
        await expect(page.locator(`${PANEL} .mdag-editor-tag-caption`)).toHaveText(['最近使ったタグ', '登録されているタグ']);
        expect(await rowTexts(page)).toEqual(['#pr:PR', '#pr:PR']);
        await editRow(page, 0);
        await expectSource(page, `- 一 #pr:${A}`, `- 二 #pr:${B}`, `- 三 #pr:${B}`);
        await editRow(page, 0);
        await expectSource(page, `- 一 #pr:${A}`, `- 二 #pr:${B}`, '- 三');
        await editRow(page, 1);
        await expectSource(page, `- 一 #pr:${A}`, `- 二 #pr:${B}`, `- 三 #pr:${A}`);
    });
});

test.describe('付け外しの一覧', () => {
    test('@editor 書いた形のまま付く。行の文字は図に描く形で、書いた字は title に出て、絞り込みは URL でも当たる', async ({ page }) => {
        await mount(page, docOf(`- 一 #tagid:${LINK} #url:"https://a.b/c,d" #x:1`, '- 二'));
        await openSelect(page, [3]);
        expect(await rowTexts(page)).toEqual(['#tagid:1281@mbp', '#url:"https://a.b/c,d"', '#x:1']);
        await expect(page.locator(`${ROW} .mdag-editor-tag-pick`).first()).toHaveAttribute('title', new RegExp(`^${`#tagid:${LINK}`.replace(/[[\]()/?.]/g, '\\$&')}\n`));
        await page.locator(`${PANEL} .mdag-editor-tag-filter`).fill('TER://');
        await expect(page.locator(ROW)).toHaveCount(1);
        await editRow(page, 0);
        await expectSource(page, `- 一 #tagid:${LINK} #url:"https://a.b/c,d" #x:1`, `- 二 #tagid:${LINK}`);
        await expectNotice(page, '「二」に #tagid:1281@mbp を付けました');
        await page.locator(`${PANEL} .mdag-editor-tag-filter`).fill('');
        await editRow(page, (await rowTexts(page)).lastIndexOf('#url:"https://a.b/c,d"'));
        await expectSource(page, `- 一 #tagid:${LINK} #url:"https://a.b/c,d" #x:1`, `- 二 #tagid:${LINK} #url:"https://a.b/c,d"`);
    });

    test('@editor 開いている間に外したリンクは、もう 1 度押すと同じリンクで付く。URL を直したあとに開くと、直したリンクが付く', async ({ page }) => {
        await mount(page, docOf(`- 一 #tagid:${LINK}`, '- 二'));
        await openSelect(page, [2]);
        await editRow(page, 0);
        await expectSource(page, '- 一', '- 二');
        await editRow(page, 0);
        await expectSource(page, `- 一 #tagid:${LINK}`, '- 二');
        await closePanel(page);
        await openAdd(page, [2]);
        await editRow(page, 0);
        await submit(page, '[1281@mbp](ter://tagid/7)');
        await expectSource(page, '- 一 #tagid:[1281@mbp](ter://tagid/7)', '- 二');
        await closePanel(page);
        await openSelect(page, [3]);
        for (const index of [0, 1]) {
            await editRow(page, index);
            await expectSource(page, '- 一 #tagid:[1281@mbp](ter://tagid/7)', '- 二 #tagid:[1281@mbp](ter://tagid/7)');
            await editRow(page, index);
            await expectSource(page, '- 一 #tagid:[1281@mbp](ter://tagid/7)', '- 二');
        }
    });
});

test('@editor キーを変えると、その値だけが新しいキーへ移る。移した先に同じリンクがもうあっても、通知と最近使ったタグは書いた値になる', async ({ page }) => {
    await mount(page, docOf(`- 一 #owner:alice,${LINK}`, `- 二 #owner:${LINK} #tagid:${LINK}`, '- 三'));
    await openAdd(page, [2]);
    await editRow(page, 1);
    await submit(page, undefined, 'tagid');
    await expectSource(page, `- 一 #owner:alice #tagid:${LINK}`, `- 二 #owner:${LINK} #tagid:${LINK}`, '- 三');
    await expectNotice(page, '「一」の #owner:1281@mbp を #tagid:1281@mbp に改めました');
    await closePanel(page);
    await openAdd(page, [3]);
    await editRow(page, 0);
    await submit(page, undefined, 'tagid');
    await expectSource(page, `- 一 #owner:alice #tagid:${LINK}`, `- 二 #tagid:${LINK}`, '- 三');
    await expectNotice(page, '「二」の #owner:1281@mbp を #tagid:1281@mbp に改めました');
    await closePanel(page);
    await openSelect(page, [4]);
    expect((await rowTexts(page))[0]).toBe('#tagid:1281@mbp');
    await editRow(page, 0);
    await expectSource(page, `- 一 #owner:alice #tagid:${LINK}`, `- 二 #tagid:${LINK}`, `- 三 #tagid:${LINK}`);
});
