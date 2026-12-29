// CSS の transform か zoom で縮めた親の中の図で、GUI 編集の押した所と、重ねて出す部品の位置が合うこと。
// 編集の層は、マウスの位置と部品の矩形を画面の px で読み、図とは図の要素の中の px でやり取りする。
// ビルドした配布物の markdag/editor で確かめる
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { MarkdagEditor } from '../src/editor';
import type { EditorHarness } from './editor-harness';

type EditorWindow = Window & { editorHarness: EditorHarness; editor: MarkdagEditor | undefined };

// 1 行のノードの高さと、上の辺から題の真ん中まで (縮めない図の px)
const ROW_HEIGHT = 20;
const TITLE_MIDDLE = 10;
// 箱の左の辺から、下線の左の端まで
const NODE_SIDE = 8;

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
type Point = [number, number];

const PARENTS = [
    { name: 'transform: scale(.5)', style: { transform: 'scale(.5)', transformOrigin: '0 0' }, scale: 0.5 },
    { name: 'zoom: .5', style: { zoom: '.5' }, scale: 0.5 },
] as const;
const PLAIN = { name: '縮めない', style: {}, scale: 1 } as const;
type Parent = (typeof PARENTS)[number] | typeof PLAIN;

const DOC = ['---', 'markdag:', '    editor:', '        mode: edit', '---', '', '# 根', '', '## 甲', '', '- 甲の一', '- 甲の二', '- 甲の三', '', '## 乙', '', '- 乙の一', '- 乙の二', ''].join('\n');
const FIRST = 3;
const SECOND = 4;
const OTHER = 6;
const OTHER_FIRST = 7;
const LAST = 8;

let errors: string[] = [];

test.beforeAll(() => {
    if (!existsSync(join(resolve('dist'), 'editor.js'))) throw new Error('dist/editor.js がない (npm run build を先に実行する)');
});

test.beforeEach(async ({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    // 箱の幅を整数にそろえる (WebKit は zoom の中で、端数のある幅を 1px 小さく答えることがあり、列の位置そのものが変わる)
    await page.addStyleTag({ content: '.mdag-node .mdag-content { width: 60px; }' });
});

test.afterEach(() => expect(errors).toEqual([]));

const frames = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    });

// 指定の見た目の親の中に編集の図を開き、選択のツールにする。根の左の辺が図の左から 208px、上下の中央が 300px に来る
async function open(page: Page, parent: Parent): Promise<void> {
    await page.evaluate(
        async ({ style, doc }) => {
            const target = window as unknown as EditorWindow;
            target.editor?.destroy();
            document.body.replaceChildren();
            const outer = document.createElement('div');
            Object.assign(outer.style, { width: 'fit-content', ...style });
            const host = document.createElement('div');
            host.id = 'figure';
            Object.assign(host.style, { width: '1000px', height: '600px' });
            outer.append(host);
            document.body.append(outer);
            target.editor = target.editorHarness.editor.mountEditor(host, doc, { animate: false });
            await document.fonts.ready;
        },
        { style: parent.style as Record<string, string>, doc: DOC },
    );
    await frames(page);
    await place(page, 200, 300);
    await page.locator('.mdag-editor-tool[data-tool="select"]').click();
}

async function place(page: Page, x: number, y: number): Promise<void> {
    await page.evaluate(({ x, y }) => (window as unknown as EditorWindow).editor?.view.setTransform({ x, y, k: 1 }), { x, y });
    await frames(page);
}

// 要素の画面の矩形
const boxOf = (page: Page, selector: string): Promise<Box> =>
    page
        .locator(selector)
        .first()
        .evaluate((element) => {
            const { left, top, right, bottom } = element.getBoundingClientRect();
            return { left, top, right, bottom };
        });
const nodeBox = (id: number): string => `.mdag-node[data-id="${id}"] .mdag-box`;
const middleOf = ({ left, top, right, bottom }: Box): Point => [(left + right) / 2, (top + bottom) / 2];
// 図の要素の中の px の矩形 (図の左上から)
async function inFigure(page: Page, parent: Parent, selector: string): Promise<Box> {
    const [area, box] = [await boxOf(page, '.mdag-viewport'), await boxOf(page, selector)];
    return {
        left: (box.left - area.left) / parent.scale,
        top: (box.top - area.top) / parent.scale,
        right: (box.right - area.left) / parent.scale,
        bottom: (box.bottom - area.top) / parent.scale,
    };
}

const selected = (page: Page): Promise<unknown> =>
    page.evaluate(() => {
        const selection = (window as unknown as EditorWindow).editor?.getSelection();
        return selection?.kind === 'nodes' ? selection.nodes.map(({ id }) => id) : (selection?.kind ?? null);
    });
const sourceOf = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as EditorWindow).editor?.getSource() ?? '');

async function drag(page: Page, from: Point, to: Point): Promise<void> {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
    await page.mouse.move(...to, { steps: 4 });
    await frames(page);
}

async function pressNode(page: Page, id: number): Promise<void> {
    await page.mouse.click(...middleOf(await boxOf(page, nodeBox(id))));
    await frames(page);
}

const near = (actual: number, expected: number, what: string, within = 1): void => expect(Math.abs(actual - expected), `${what}: ${actual} と ${expected}`).toBeLessThanOrEqual(within);
const SIDES = ['left', 'top', 'right', 'bottom'] as const;
function sameBox(actual: Box, expected: Box, what: string, within = 1, sides: ReadonlyArray<(typeof SIDES)[number]> = SIDES): void {
    for (const side of sides) near(actual[side], expected[side], `${what} の ${side}`, within);
}

for (const parent of PARENTS) {
    test.describe(`${parent.name} の親の中 @editor @scaled-parent`, () => {
        const { scale } = parent;

        test('矩形選択は、マウスカーソルの通った所に描かれ、囲んだノードだけを選ぶ @editor', async ({ page }) => {
            await open(page, parent);
            const [first, second] = [await boxOf(page, nodeBox(FIRST)), await boxOf(page, nodeBox(SECOND))];
            const from: Point = [first.right + 60 * scale, first.top - 20 * scale];
            const to: Point = [first.left + 5 * scale, second.top + 5 * scale];
            await drag(page, from, to);
            const drawn = await boxOf(page, '.mdag-editor-marquee');
            sameBox(drawn, { left: to[0], top: from[1], right: from[0], bottom: to[1] }, '矩形');
            await page.mouse.up();
            await expect.poll(() => selected(page)).toEqual([FIRST, SECOND]);
        });

        test('付け替えのドラッグは、影がマウスカーソルに付き、カーソルの下のノードへ移る @editor', async ({ page }) => {
            await open(page, parent);
            const target = middleOf(await boxOf(page, nodeBox(OTHER)));
            await drag(page, middleOf(await boxOf(page, nodeBox(FIRST))), target);
            await expect(page.locator('.mdag-node[data-drop-target]')).toHaveAttribute('data-id', String(OTHER));
            const ghost = await boxOf(page, '.mdag-editor-ghost');
            near(ghost.left, target[0] + 14 * scale, '影の左');
            near(ghost.top, target[1] + 12 * scale, '影の上');
            await page.mouse.up();
            await expect.poll(() => sourceOf(page)).toMatch(/## 乙[\s\S]*- 甲の一/);
            expect(await sourceOf(page)).toContain('## 甲\n\n- 甲の二\n- 甲の三\n');
        });

        test('付け替えのドラッグを、ノードから外れた所で離しても移らない @editor', async ({ page }) => {
            await open(page, parent);
            const before = await sourceOf(page);
            const other = await boxOf(page, nodeBox(OTHER));
            await drag(page, middleOf(await boxOf(page, nodeBox(FIRST))), [other.left - 12 * scale, other.top - 12 * scale]);
            await expect(page.locator('.mdag-node[data-drop-target]')).toHaveCount(0);
            await page.mouse.up();
            await frames(page);
            expect(await sourceOf(page)).toBe(before);
        });

        test('線を引くドラッグは、マウスカーソルまで線を引き、カーソルの下のノードを移す先にして、その左の端の題の高さにつなぐ @editor', async ({ page }) => {
            await open(page, parent);
            await pressNode(page, FIRST);
            const node = await boxOf(page, nodeBox(LAST));
            const target = middleOf(node);
            const ground: [number, number] = [target[0], node.bottom + 60 * scale];
            await drag(page, middleOf(await boxOf(page, '.mdag-editor-handle[data-handle="link"] circle')), ground);
            await expect(page.locator('.mdag-node[data-drop-target]')).toHaveCount(0);
            const end = async (): Promise<[number, number]> => middleOf(await boxOf(page, '.mdag-editor-link-layer circle'));
            const [x, y] = await end();
            near(x, ground[0], '線の先の左右');
            near(y, ground[1], '線の先の上下');

            await page.mouse.move(...target);
            await frames(page);
            await expect(page.locator('.mdag-node[data-drop-target]')).toHaveAttribute('data-id', String(LAST));
            const [left, middle] = await end();
            near(left, node.left - NODE_SIDE * scale, 'ノードの左の端');
            near(middle, node.top + (TITLE_MIDDLE * (node.bottom - node.top)) / ROW_HEIGHT, '題の高さ');
            await page.keyboard.press('Escape');
            await page.mouse.up();
        });

        test('名前の入力、コンテキストメニュー、まとめたグループの名前の入力、全体表示、検索の移動が、縮めない図と同じ所に来る @editor', async ({ page }) => {
            const places = async (shown: Parent): Promise<Record<string, Box>> => {
                await open(page, shown);
                const found: Record<string, Box> = {};
                await pressNode(page, FIRST);
                found['ノードの上のメニュー'] = await inFigure(page, shown, '.mdag-editor-bar');
                found['つまみ'] = await inFigure(page, shown, '.mdag-editor-handle[data-handle="child"]');
                await page.keyboard.press('Enter');
                await expect(page.locator('.mdag-editor-name-input[data-for="node"]')).toBeFocused();
                found['名前の入力'] = await inFigure(page, shown, '.mdag-editor-name-input[data-for="node"]');
                found['名前'] = await inFigure(page, shown, `.mdag-node[data-id="${FIRST}"] .mdag-content`);
                await page.keyboard.press('Escape');

                // ノードがツールボックスの下に隠れる所まで動かす
                await place(page, -60, 300);
                found['左の端のメニュー'] = await inFigure(page, shown, '.mdag-editor-bar');
                found['ツールボックス'] = await inFigure(page, shown, '.mdag-editor-toolbox');

                // 離れた 2 つをまとめると枠が 2 つでき、図の中に収まるほうの名前の所に入力が出る。上の枠は図の上へ外しておく
                await place(page, 200, 300);
                await pressNode(page, FIRST);
                await page.keyboard.down('Shift');
                await pressNode(page, OTHER_FIRST);
                await page.keyboard.up('Shift');
                await expect.poll(() => selected(page)).toEqual([FIRST, OTHER_FIRST]);
                await place(page, 200, 40);
                await page.keyboard.press('ControlOrMeta+g');
                await expect(page.locator('.mdag-editor-name-input[data-for="group"]')).toBeFocused();
                found['まとめたグループの名前の入力'] = await inFigure(page, shown, '.mdag-editor-name-input[data-for="group"]');
                await page.keyboard.press('Escape');
                await page.keyboard.press('Escape');

                await page.evaluate(() => (window as unknown as EditorWindow).editor?.fit());
                await frames(page);
                found['全体表示の根'] = await inFigure(page, shown, nodeBox(1));
                found['全体表示の葉'] = await inFigure(page, shown, nodeBox(LAST));

                await place(page, -190, 300);
                await page.locator('#figure').focus();
                await page.keyboard.press('ControlOrMeta+f');
                await page.keyboard.type('甲の三');
                await frames(page);
                found['検索で移った一致'] = await inFigure(page, shown, '.mdag-node[data-search-current] .mdag-box');
                return found;
            };
            const plain = await places(PLAIN);
            const scaled = await places(parent);
            // zoom の中では、ブラウザが 1px の枠線を画面の 1px より細くしないので、部品の辺が画面の 1px ぶん広がる (0.1 は Firefox の矩形の刻み)。
            // 字の幅と行の高さの丸めも変わるので、字で大きさの決まる 2 つは、位置をそろえている辺だけを比べる
            const within = 'zoom' in parent.style ? 1 / scale + 0.1 : 1;
            const placed: Record<string, ReadonlyArray<(typeof SIDES)[number]>> = { 左の端のメニュー: ['left', 'bottom'], まとめたグループの名前の入力: ['left', 'top'] };
            for (const [what, box] of Object.entries(scaled)) sameBox(box, plain[what] as Box, what, within, placed[what]);

            // 縮めない図の側も、名前の上に出て、ツールボックスに隠れていないこと
            const { 名前の入力: input, 名前: name, 左の端のメニュー: menu, ツールボックス: toolbox, 検索で移った一致: match, 全体表示の根: root } = scaled as Record<string, Box>;
            near(input?.left ?? Number.NaN, (name?.left ?? Number.NaN) - 4, '名前の入力の左', 2);
            near(input?.top ?? Number.NaN, (name?.top ?? Number.NaN) - 2, '名前の入力の上', 2);
            const edge = toolbox?.right ?? Number.NaN;
            for (const box of [menu, match, root]) expect(box?.left).toBeGreaterThanOrEqual(edge);
        });

        test('何も選んでいないときの矢印キーは、マウスカーソルにいちばん近いノードを選ぶ @editor', async ({ page }) => {
            await open(page, parent);
            for (const id of [OTHER_FIRST, FIRST]) {
                const box = await boxOf(page, nodeBox(id));
                await page.mouse.move(box.right + 20 * scale, (box.top + box.bottom) / 2);
                await page.locator('#figure').focus();
                await page.keyboard.press('Escape');
                await page.keyboard.press('ArrowDown');
                await expect.poll(() => selected(page)).toEqual([id]);
            }
        });

        test('メニューのタスクのボタンを押しても、メニューは押した所に残り、もう一度押すと元に戻る @editor', async ({ page }) => {
            await open(page, parent);
            await pressNode(page, FIRST);
            const before = await sourceOf(page);
            const button = '.mdag-editor-bar-button[data-command="task"]';
            const start = await boxOf(page, button);
            const at = middleOf(start);
            await page.mouse.click(...at);
            await expect.poll(() => sourceOf(page)).toContain('- [ ] 甲の一');
            await frames(page);
            const held = await boxOf(page, button);
            near(held.left, start.left, 'ボタンの左');
            await page.mouse.click(...at);
            await expect.poll(() => sourceOf(page)).toBe(before);
        });
    });
}

// 図の画面の大きさは、0.5 倍の 1000x600 でも等倍の 500x300 でも同じ
for (const halved of [false, true]) {
    test(`図の大きさと親の倍率を同時に ${halved ? '1000x600 の 0.5 倍' : '500x300 の等倍'} へ替えた、その同じ処理の中の全体表示が、ツールボックスを避けた所に収まる @editor @scaled-parent`, async ({ page }) => {
        await open(page, halved ? PLAIN : PARENTS[0]);
        const fits = await page.evaluate(async (halved) => {
            const { editor } = window as unknown as EditorWindow;
            const host = document.querySelector('#figure') as HTMLElement;
            const outer = host.parentElement as HTMLElement;
            const show = (half: boolean): void => {
                Object.assign(host.style, half ? { width: '1000px', height: '600px' } : { width: '500px', height: '300px' });
                Object.assign(outer.style, { transform: half ? 'scale(.5)' : 'none', transformOrigin: '0 0' });
            };
            const settle = async (): Promise<void> => {
                for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
            };
            show(!halved);
            await settle();
            editor?.fit();
            show(halved);
            editor?.fit();
            const now = editor?.view.getTransform();
            await settle();
            editor?.fit();
            return [now, editor?.view.getTransform()];
        }, halved);
        for (const key of ['x', 'y', 'k'] as const) expect(fits[0]?.[key]).toBeCloseTo(fits[1]?.[key] ?? Number.NaN, 2);
    });
}
