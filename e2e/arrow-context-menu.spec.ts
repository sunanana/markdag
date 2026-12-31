// GUI 編集の矢印キーと、マウスの操作の境目。
// - 矢印キーで動いている間は、コンテキストメニューを DOM から外しておく (すぐ上のノードに重なって、次の行き先が見えなくなるため)。
//   また出るのは、マウスカーソルの座標が変わったとき、図のノードを押したとき、矢印キー以外の操作で別のノードを選んだとき
// - ドラッグの途中と、ドラッグのあとと、行き先がないときの反応の途中で押したとき
// ビルドした配布物の図で、キーとマウスを使って見る。先に npm run build
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { EditorHarness } from './editor-harness';
import type { MarkdagEditor } from '../src/editor';

type MenuWindow = Window & {
    editorHarness: EditorHarness;
    editor?: MarkdagEditor;
    // 始まった反応で動いたノードの番号
    pushed: number[];
    // 新しく始まる反応を留めるか (進む速さをほぼ 0 にする。一時停止にすると、図の側からは終わった動きと同じに見える)
    isHeld: boolean;
    reactions(): Animation[];
    // ページに届いた pointermove の座標
    pointerMoves: string[];
};
type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
type Spot = { x: number; y: number };

const AREA = { width: 1200, height: 800 };
// 反応のいちばん遠い所に着く時刻 (ms) と、そのときの画面の px
const FARTHEST = 84;
const DISTANCE = 6;

const md = (lines: string[]): string => `${lines.join('\n')}\n`;

// 左から右。設計、実装、テスト が縦に並ぶ
const LR = md(['---', 'markdag:', '    groups:', '        dev: { label: 開発, boundary: true }', '---', '# 企画', '## 設計', '- 画面', '- API', '## 実装 %dev', '- フロント %dev', '## テスト', '- 単体']);
// 上から下。設計 と 実装 が横に並ぶ
const TB = md(['---', 'markdag:', '    direction: TB', '---', '# 企画', '## 設計', '- 画面', '## 実装', '- フロント']);

const menu = (page: Page): Locator => page.locator('#a .mdag-editor-bar');

let errors: string[] = [];

test.beforeEach(({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
});
test.afterEach(() => {
    expect(errors, 'ページのエラー').toEqual([]);
});

async function frames(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

// 図を開き、図の要素にフォーカスを置く (マウスは 1 度も動かさない)
async function mount(page: Page, source: string): Promise<void> {
    await page.setViewportSize(AREA);
    await page.goto('/e2e/editor-harness.html');
    await page.waitForFunction(() => 'editorHarness' in window);
    await page.evaluate(
        ({ source, area }) => {
            const target = window as unknown as MenuWindow;
            const container = document.getElementById('a');
            if (!container) throw new Error('#a がない');
            Object.assign(container.style, { width: `${area.width}px`, height: `${area.height}px` });
            Object.assign(target, { pushed: [], isHeld: false, pointerMoves: [] });
            document.addEventListener('pointermove', (event) => target.pointerMoves.push(`${event.clientX},${event.clientY}`), { capture: true });
            const isReaction = ({ effect }: Animation): boolean => effect instanceof KeyframeEffect && effect.getKeyframes().some((frame) => 'translate' in frame);
            target.reactions = () => document.getAnimations().filter(isReaction);
            const { animate } = Element.prototype;
            Element.prototype.animate = function (...args) {
                const animation = animate.apply(this, args);
                if (!isReaction(animation)) return animation;
                if (target.isHeld) animation.playbackRate = 1e-6;
                if (this instanceof HTMLElement && this.classList.contains('mdag-node')) target.pushed.push(Number(this.dataset.id));
                return animation;
            };
            target.editor = target.editorHarness.editor.mountEditor(container, source, { mode: 'edit', animate: false });
            container.focus();
        },
        { source, area: AREA },
    );
    await expect(page.locator('#a .mdag-node').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await frames(page);
}

const selected = (page: Page): Promise<string> =>
    page.evaluate(() => {
        const selection = (window as unknown as MenuWindow).editor!.getSelection();
        return selection.kind === 'nodes' ? selection.nodes.map((node) => node.refText).join() : selection.kind;
    });
const sourceOf = (page: Page): Promise<string> => page.evaluate(() => (window as unknown as MenuWindow).editor!.getSource());
const pushed = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as MenuWindow).pushed);

// 反応で動いている途中の部品の数
const running = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as MenuWindow).reactions().length);

// 見えているノードの箱 (画面の px)
const boxes = (page: Page): Promise<Record<string, { x: number; y: number; width: number; height: number }>> =>
    page.evaluate(() => {
        const nodes = (window as unknown as MenuWindow).editor!.view.getDocument()?.parsed.nodes ?? [];
        return Object.fromEntries(
            nodes.flatMap((node) => {
                const box = document.querySelector(`#a .mdag-node[data-id="${node.id}"] .mdag-box`);
                if (!box) return [];
                const { x, y, width, height } = box.getBoundingClientRect();
                return [[node.refText, { x, y, width, height }]];
            }),
        );
    });

async function centerOf(page: Page, label: string): Promise<Spot> {
    const box = (await boxes(page))[label];
    if (!box) throw new Error(`「${label}」の箱がない`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// ノードをマウスで押して選ぶ。コンテキストメニューが出ているところから始める
async function clickNode(page: Page, label: string): Promise<Spot> {
    const spot = await centerOf(page, label);
    await page.mouse.click(spot.x, spot.y);
    expect(await selected(page)).toBe(label);
    await expect(menu(page), `「${label}」を押して選んだあと`).toBeVisible();
    return spot;
}

// 矢印キーを押して、選んだノードを確かめる
async function arrows(page: Page, ...steps: ReadonlyArray<[key: ArrowKey, label: string]>): Promise<void> {
    for (const [key, label] of steps) {
        await page.keyboard.press(key);
        expect(await selected(page), key).toBe(label);
    }
}

// 少し待っても、コンテキストメニューが DOM にない
async function expectNoMenu(page: Page, message: string): Promise<void> {
    await expect(menu(page), message).toHaveCount(0);
    await frames(page);
    expect(await menu(page).count(), message).toBe(0);
}

const buttonNames = (page: Page): Promise<string[]> => menu(page).getByRole('button').allInnerTexts().then((names) => names.map((name) => name.trim()));

// マウスカーソルを動かさずに押して離す (playwright の click は動きの知らせも出す)
async function pressHere(page: Page): Promise<void> {
    await page.mouse.down();
    await page.mouse.up();
}

test.describe('コンテキストメニュー', () => {
    test('@editor 矢印キーで動くと DOM から外れ、マウスカーソルが 1px 動くと、押して選んだときと同じ所に出る', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '実装');
        const place = await menu(page).boundingBox();
        const { x, y } = await clickNode(page, '設計');
        await page.keyboard.press('ArrowDown');
        expect(await selected(page)).toBe('実装');
        expect(await menu(page).count(), 'キーを受けたその場で外れる').toBe(0);
        await expectNoMenu(page, '矢印キーのあと');
        await page.mouse.move(x + 1, y);
        await expect(menu(page)).toBeVisible();
        expect(await menu(page).boundingBox()).toEqual(place);
        // 出したあとに動けば、また隠れる
        await arrows(page, ['ArrowDown', 'テスト']);
        await expectNoMenu(page, '出し直したあとの矢印キー');
    });

    test('@editor 何も選んでいないところから、矢印キーで 1 つ目を選んだときも出さない', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await page.keyboard.press('Escape');
        expect(await selected(page)).toBe('none');
        await arrows(page, ['ArrowDown', '設計']);
        await expectNoMenu(page, '1 つ目を選んだあと');
        const { x, y } = await centerOf(page, '設計');
        await page.mouse.move(x, y + 1);
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 図だけが動いて、マウスカーソルの座標が変わらない知らせでは出さない', async ({ page }) => {
        await mount(page, LR);
        const { x, y } = await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        const counted = (): Promise<number> => page.evaluate(() => (window as unknown as MenuWindow).pointerMoves.length);
        for (const [name, act] of [
            ['パン', () => page.evaluate(() => (window as unknown as MenuWindow).editor!.view.panBy(40, 30))],
            ['ホイールでパン', () => page.mouse.wheel(20, 30)],
            ['枝を閉じる', () => page.evaluate(() => (window as unknown as MenuWindow).editor!.view.setFolded([2]))],
        ] as ReadonlyArray<[string, () => Promise<unknown>]>) {
            await act();
            await expectNoMenu(page, name);
            const before = await counted();
            await page.mouse.move(x, y);
            await expect.poll(counted, '前提: 同じ座標の動きの知らせが届いた').toBeGreaterThan(before);
            await expectNoMenu(page, `${name}のあとの、同じ座標の知らせ`);
        }
        await page.mouse.move(x, y - 1);
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 初めて受けた座標は覚えるだけで、そこから動いたら出す', async ({ page }) => {
        await mount(page, LR);
        await arrows(page, ['ArrowDown', '企画'], ['ArrowRight', '実装']);
        expect(await page.evaluate(() => (window as unknown as MenuWindow).pointerMoves), '前提: まだマウスの知らせを受けていない').toEqual([]);
        await page.mouse.move(700, 500);
        expect(await page.evaluate(() => (window as unknown as MenuWindow).pointerMoves.length)).toBeGreaterThan(0);
        await expectNoMenu(page, '初めての座標');
        await page.mouse.move(700, 500);
        await expectNoMenu(page, '同じ座標');
        await page.mouse.move(700, 501);
        await expect(menu(page)).toBeVisible();
    });

    test('@editor マウスカーソルがウィンドウの外へ出たら、戻った所の座標は覚えるだけで、そこから動いたら出す', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerout', { pointerType: 'mouse', bubbles: true })));
        await page.mouse.move(700, 500);
        await expectNoMenu(page, '戻った所');
        await page.mouse.move(700, 501);
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 矢印キーで同じノードに戻って、マウスを動かさずにそのノードを押すと出る', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装'], ['ArrowUp', '設計']);
        await expectNoMenu(page, '同じノードに戻ったあと');
        await page.mouse.down();
        expect(await menu(page).count(), '押したその場で出る').toBe(1);
        await page.mouse.up();
        await expect(menu(page)).toBeVisible();
        expect(await selected(page)).toBe('設計');
    });

    test('@editor マウスを動かさずに、カーソルの下へ来た別のノードを押すと出る', async ({ page }) => {
        await mount(page, LR);
        const at = await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        const other = await centerOf(page, 'テスト');
        await page.evaluate(({ dx, dy }) => (window as unknown as MenuWindow).editor!.view.panBy(dx, dy), { dx: at.x - other.x, dy: at.y - other.y });
        await expectNoMenu(page, '図が動いたあと');
        await pressHere(page);
        expect(await selected(page)).toBe('テスト');
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 矢印キー以外のキーで別のノードを選ぶと、マウスを動かさなくても出る', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        await page.keyboard.press('Tab');
        await expect(page.locator('#a .mdag-editor-name-input[data-for="node"]')).toBeVisible();
        await expectNoMenu(page, '名前の入力の間');
        await page.keyboard.insertText('結合');
        await page.keyboard.press('Enter');
        await expect.poll(() => selected(page)).toBe('結合');
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 前に足した兄弟は、選んでいたノードと番号が同じでも、別のノードとして出す', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        const selection = (): Promise<unknown> => page.evaluate(() => (window as unknown as MenuWindow).editor!.getSelection());
        expect(await selection()).toEqual({ kind: 'nodes', nodes: [{ id: 5, refText: '実装' }] });
        await page.keyboard.press('ControlOrMeta+Shift+Enter');
        await page.keyboard.insertText('見積もり');
        await page.keyboard.press('Enter');
        await expect.poll(selection).toEqual({ kind: 'nodes', nodes: [{ id: 5, refText: '見積もり' }] });
        await expect(menu(page)).toBeVisible();
    });

    test('@editor 同じノードのまま Markdown を変えても、入力とパネルを閉じても、隠したまま。出したときの中身は変えたあとのもの', async ({ page }) => {
        await mount(page, LR);
        const { x, y } = await clickNode(page, '設計');
        expect(await buttonNames(page)).toContain('タスク化');
        await arrows(page, ['ArrowDown', '実装']);
        const nameInput = page.locator('#a .mdag-editor-name-input[data-for="node"]');
        const steps: ReadonlyArray<[name: string, act: () => Promise<unknown>]> = [
            ['X でタスクにする', () => page.keyboard.press('x')],
            ['元に戻す', () => page.evaluate(() => (window as unknown as MenuWindow).editor!.undo())],
            ['X でもう 1 度', () => page.keyboard.press('x')],
            [
                '名前を変えて決める',
                async () => {
                    await page.keyboard.press('Enter');
                    await expect(nameInput).toBeVisible();
                    await page.keyboard.insertText('組み立て');
                    await page.keyboard.press('Enter');
                    await expect(nameInput).toBeHidden();
                    expect(await selected(page)).toContain('組み立て');
                },
            ],
            [
                '名前の入力をやめる',
                async () => {
                    await page.keyboard.press('Enter');
                    await expect(nameInput).toBeVisible();
                    await page.keyboard.press('Escape');
                    await expect(nameInput).toBeHidden();
                },
            ],
            [
                '詳細の入力をやめる',
                async () => {
                    const details = page.locator('#a .mdag-editor-details-editor');
                    await page.keyboard.press('d');
                    await expect(details).toBeVisible();
                    await page.keyboard.press('Escape');
                    await expect(details).toBeHidden();
                },
            ],
            [
                'タグのパネルを閉じる',
                async () => {
                    const panel = page.locator('#a .mdag-editor-tag-panel');
                    await page.keyboard.press('t');
                    await expect(panel).toBeVisible();
                    await page.keyboard.press('Escape');
                    await expect(panel).toBeHidden();
                },
            ],
            ['外からの差し替え', () => page.evaluate(() => void (window as unknown as MenuWindow).editor!.setSource(`${(window as unknown as MenuWindow).editor!.getSource()}- 結合\n`))],
        ];
        const before = await sourceOf(page);
        for (const [name, act] of steps) {
            await act();
            await expectNoMenu(page, name);
            expect(await page.evaluate(() => (window as unknown as MenuWindow).editor!.getSelection()), name).toMatchObject({ kind: 'nodes', nodes: [{ id: 5 }] });
        }
        expect(await sourceOf(page), '前提: Markdown が変わった').not.toBe(before);
        await page.mouse.move(x + 1, y);
        await expect(menu(page)).toBeVisible();
        expect(await buttonNames(page)).toContain('タスク解除');
    });

    test('@editor 行き先がなかったときは、出ていれば出たまま、隠れていれば隠れたまま', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, 'テスト');
        const place = await menu(page).boundingBox();
        await arrows(page, ['ArrowDown', 'テスト']);
        await frames(page);
        expect(await menu(page).boundingBox(), '出ていたとき').toEqual(place);
        await arrows(page, ['ArrowUp', '実装'], ['ArrowDown', 'テスト'], ['ArrowDown', 'テスト']);
        await expectNoMenu(page, '隠れていたとき');
        expect((await pushed(page)).length, '前提: 2 回とも行き先がない').toBe(2);
    });

    test('@editor 2 つ以上とグループを選んだときは出し、矢印キーで 1 つの選択になったら隠す', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装'], ['ArrowUp', '設計']);
        const other = await centerOf(page, 'テスト');
        await page.keyboard.down('Shift');
        await page.mouse.click(other.x, other.y);
        await page.keyboard.up('Shift');
        expect(await selected(page)).toBe('設計,テスト');
        await expect(menu(page)).toBeVisible();
        expect(await buttonNames(page)).toContain('既存のノードへ合流');
        await expect(page.locator('#a .mdag-editor-selection-bounds')).toBeVisible();
        await arrows(page, ['ArrowUp', '実装']);
        await expectNoMenu(page, '2 つから動いたあと');
        await expect(page.locator('#a .mdag-editor-selection-bounds')).toHaveCount(0);
        // 動かしたマウスカーソルで出るメニューが、枠のラベルに重なる
        await page.keyboard.press('Escape');
        const label = await page.locator('#a .mdag-frames text', { hasText: '開発' }).boundingBox();
        if (!label) throw new Error('枠のラベルがない');
        await page.mouse.click(label.x + label.width / 2, label.y + label.height / 2);
        expect(await selected(page)).toBe('group');
        await expect(menu(page)).toBeVisible();
        expect(await buttonNames(page)).toContain('グループ解除');
        await page.keyboard.press('ArrowDown');
        expect(await selected(page)).not.toBe('group');
        await expectNoMenu(page, 'グループから動いたあと');
    });

    test('@editor メニューのボタンにフォーカスがあるときに動いても、続けてキーで動ける', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await menu(page).getByRole('button').first().focus();
        await arrows(page, ['ArrowDown', '実装'], ['ArrowDown', 'テスト']);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe('a');
    });

    test('@editor 指の動きでは出さない', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowDown', '実装']);
        const move = (pointerType: string, x: number): Promise<unknown> =>
            page.evaluate(({ pointerType, x }) => document.getElementById('a')?.dispatchEvent(new PointerEvent('pointermove', { pointerType, clientX: x, clientY: 600, bubbles: true })), { pointerType, x });
        await move('touch', 500);
        await move('touch', 520);
        await expectNoMenu(page, '指');
        await move('mouse', 540);
        await expect(menu(page)).toBeVisible();
    });
});

test.describe('ドラッグとの境目', () => {
    const ghost = (page: Page): Locator => page.locator('#a .mdag-editor-ghost');

    test('@editor 付け替えのドラッグの途中の矢印キーは選択だけを動かし、ドラッグと影は続く。行き先がなくても反応は出ない', async ({ page }) => {
        await mount(page, LR);
        const from = await clickNode(page, 'テスト');
        await page.mouse.down();
        await page.mouse.move(from.x, from.y + 60);
        await expect(ghost(page)).toBeVisible();
        await arrows(page, ['ArrowDown', 'テスト'], ['ArrowRight', '単体'], ['ArrowRight', '単体']);
        expect(await pushed(page), '反応').toEqual([]);
        await expect(ghost(page)).toBeVisible();
        await expectNoMenu(page, 'ドラッグの途中の矢印キー');
        const to = await centerOf(page, '設計');
        await page.mouse.move(to.x, to.y);
        await expect(ghost(page)).toContainText('テスト');
        await page.mouse.up();
        await expect(ghost(page)).toHaveCount(0);
        expect(await selected(page), '動かしたのは、初めに押したノード').toBe('テスト');
        expect(await sourceOf(page)).toMatch(/## 設計\n- 画面\n- API\n[^\n]*テスト\n[^\n]*単体\n## 実装/);
    });

    // P と Q が縦に並び、P からの矢印が入る B は Q の下へ移しても、文書の中の順番 (番号) が変わらない
    const SAME_NUMBER = md(['---', 'markdag:', '    relations:', '        depends:', '            - P --> B', '---', '# 根', '## P', '## Q', '## B']);

    test('@editor 付け替えたあとは、移した先からいちばん近いノードへ動き、来た道では戻らない', async ({ page }) => {
        await mount(page, SAME_NUMBER);
        await clickNode(page, 'P');
        await arrows(page, ['ArrowRight', 'B'], ['ArrowLeft', 'P'], ['ArrowRight', 'B']);
        const [from, to] = [await centerOf(page, 'B'), await centerOf(page, 'Q')];
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await page.mouse.up();
        expect(await sourceOf(page)).toMatch(/- P --> B\n[^]*\n## Q\n\s*### B\n$/);
        expect(await selected(page)).toBe('B');
        const after = await boxes(page);
        expect(Math.abs((after.B?.y ?? 0) - (after.Q?.y ?? 0)), '前提: B は Q の右にある').toBeLessThan(Math.abs((after.B?.y ?? 0) - (after.P?.y ?? 0)));
        await arrows(page, ['ArrowLeft', 'Q']);
    });

    test('@editor Esc でドラッグをやめたあとは、来た道で戻る', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, '設計');
        await arrows(page, ['ArrowRight', '画面']);
        // 画面 の兄弟の + が API に重なるので、選択を外してから押す。API から来ると、→ は同じ近さの 画面 ではなく API へ戻る
        await page.keyboard.press('Escape');
        await clickNode(page, 'API');
        await arrows(page, ['ArrowLeft', '設計']);
        const from = await centerOf(page, '設計');
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(from.x + 40, from.y + 80);
        await expect(ghost(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(ghost(page)).toHaveCount(0);
        await page.mouse.up();
        expect(await selected(page)).toBe('設計');
        await arrows(page, ['ArrowRight', 'API']);
    });

    test('@editor 線を引くドラッグの途中の矢印キーも選択だけを動かし、離すと、初めに選んでいたノードから線を引く', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, 'テスト');
        const dot = await page.locator('#a [data-handle="link"]').boundingBox();
        if (!dot) throw new Error('線を引く点がない');
        await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
        await page.mouse.down();
        await page.mouse.move(dot.x + 40, dot.y + 60);
        await expect(page.locator('#a .mdag-editor-link-preview')).toBeVisible();
        await arrows(page, ['ArrowDown', 'テスト'], ['ArrowUp', '実装']);
        expect(await pushed(page), '反応').toEqual([]);
        await expect(page.locator('#a .mdag-editor-link-preview')).toBeVisible();
        await expectNoMenu(page, 'ドラッグの途中の矢印キー');
        const to = await centerOf(page, 'API');
        await page.mouse.move(to.x, to.y);
        await page.mouse.up();
        await expect.poll(() => sourceOf(page)).toContain('テスト --> API');
        expect(await selected(page)).toBe('edge');
        await expect(page.locator('#a .mdag-editor-link-preview')).toBeHidden();
    });

    test('@editor 範囲選択の途中の矢印キーも選択だけを動かし、離すと、囲んだノードを選ぶ', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, 'テスト');
        const [first, last] = [(await boxes(page))['画面'], (await boxes(page)).API];
        if (!first || !last) throw new Error('箱がない');
        await page.mouse.move(first.x + first.width + 200, first.y - 30);
        await page.mouse.down();
        await page.mouse.move(first.x + first.width / 2, first.y - 10);
        const marquee = page.locator('#a .mdag-editor-marquee');
        await expect(marquee).toBeVisible();
        await arrows(page, ['ArrowDown', 'テスト'], ['ArrowUp', '実装']);
        expect(await pushed(page), '反応').toEqual([]);
        await expect(marquee).toBeVisible();
        await expectNoMenu(page, '範囲選択の途中の矢印キー');
        await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
        await page.mouse.up();
        await expect(marquee).toHaveCount(0);
        expect(await selected(page)).toBe('画面,API');
        await expect(menu(page)).toBeVisible();
    });
});

test.describe('反応の途中で押す', () => {
    // 子 は ↑ ↓ → に行き先がない。根 は ← ↑ ↓ に行き先がない
    const PAIR = md(['# 根', '## 子']);
    const STEP: Record<ArrowKey, Spot> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

    // 反応をいちばん遠い所で留める
    async function push(page: Page, key: ArrowKey): Promise<void> {
        await page.evaluate(() => void ((window as unknown as MenuWindow).isHeld = true));
        await page.keyboard.press(key);
        // 選んだ次のコマで部品が置き直されると、始まる前の動きは初めからになるので、そのあとで留める
        await frames(page);
        await page.evaluate((farthest) => {
            for (const animation of (window as unknown as MenuWindow).reactions()) animation.currentTime = farthest;
        }, FARTHEST);
        expect(await running(page), `${key} の反応の途中`).toBeGreaterThan(0);
    }

    for (const [name, isStrip] of [['真ん中', false], ['元の位置からはみ出した所', true]] as const) {
        test(`@editor 見えているノードの${name}を押すとつかめて、移したあとに部品のずれが残らない`, async ({ page }) => {
            const drop = async (isPushed: boolean): Promise<unknown> => {
                await mount(page, LR);
                await clickNode(page, 'テスト');
                const box = (await boxes(page))['テスト'];
                if (!box) throw new Error('箱がない');
                if (isPushed) await push(page, 'ArrowDown');
                const at = { x: box.x + box.width / 2, y: isStrip && isPushed ? box.y + box.height + DISTANCE / 2 : box.y + box.height / 2 };
                await page.mouse.move(at.x, at.y);
                await page.mouse.down();
                expect(await running(page), '押したあと').toBe(0);
                expect((await boxes(page))['テスト'], '押したあとの位置').toEqual(box);
                const to = await centerOf(page, '設計');
                await page.mouse.move(to.x, to.y, { steps: 3 });
                await expect(page.locator('#a .mdag-editor-ghost')).toContainText('テスト');
                await page.mouse.up();
                expect(await selected(page)).toBe('テスト');
                await page.mouse.move(AREA.width - 5, AREA.height - 5);
                await frames(page);
                return page.evaluate(() =>
                    [...document.querySelectorAll('#a .mdag-box, #a .mdag-underline, #a .mdag-fold, #a .mdag-editor-handle, #a .mdag-editor-task-check, #a .mdag-editor-bar')].map((element) => {
                        const { x, y, width, height } = element.getBoundingClientRect();
                        return [element.getAttribute('class'), x, y, width, height];
                    }),
                );
            };
            const plain = await drop(false);
            expect(await drop(true)).toEqual(plain);
        });
    }

    test('@editor 離す相手は、反応の途中のずれた箱ではなく、元の位置の箱で決める', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, 'テスト');
        const box = (await boxes(page))['テスト'];
        if (!box) throw new Error('箱がない');
        const before = await sourceOf(page);
        await push(page, 'ArrowDown');
        const strip = { x: box.x + box.width / 2, y: box.y + box.height + DISTANCE / 2 };
        await page.mouse.move(strip.x, strip.y);
        await page.mouse.down();
        await page.mouse.move(strip.x, strip.y + 40);
        await page.mouse.move(strip.x, strip.y);
        await page.mouse.up();
        // 自分の箱の上で離したら何も出ない。箱の外なので、離し方の案内が出る
        await expect(page.locator('#a .mdag-editor-snackbar')).toContainText('ほかのノードの上で離すと');
        expect(await sourceOf(page)).toBe(before);
    });

    // ボタンの周りの点 (画面の整数の px の「x,y」)。hits はボタンに当たる点、others はほかのノードか部品に当たる点
    const spotsAround = (page: Page, button: string): Promise<{ hits: string[]; others: string[] }> =>
        page.evaluate((button) => {
            const element = document.querySelector(button);
            if (!element) throw new Error(`${button} がない`);
            const area = element.getBoundingClientRect();
            const parts = '.mdag-node, .mdag-fold, [data-handle], .mdag-editor-task-check';
            const found: { hits: string[]; others: string[] } = { hits: [], others: [] };
            for (let y = Math.floor(area.top) - 14; y <= area.bottom + 14; y += 1) {
                for (let x = Math.floor(area.left) - 14; x <= area.right + 14; x += 1) {
                    const hit = document.elementFromPoint(x, y);
                    const part = hit?.closest(parts) ?? null;
                    if (hit?.closest(button)) found.hits.push(`${x},${y}`);
                    else if (part !== null && part !== element.closest(parts)) found.others.push(`${x},${y}`);
                }
            }
            return found;
        }, button);
    const hitsOf = async (page: Page, button: string): Promise<string[]> => (await spotsAround(page, button)).hits;

    // 反応の途中で、ボタンに当たる点。edge は動いた分だけはみ出した所 (元の位置では何にも当たらない)、inner は元の位置でも当たる所
    async function pushedSpots(page: Page, button: string, key: ArrowKey): Promise<{ edge: Spot; inner: Spot }> {
        const { hits, others } = await spotsAround(page, button);
        const [rest, taken] = [new Set(hits), new Set(others)];
        await push(page, key);
        const shifted = await hitsOf(page, button);
        const middleOf = (spots: string[]): Spot => {
            const [x, y] = (spots[Math.floor(spots.length / 2)] ?? '').split(',').map(Number);
            if (x === undefined || y === undefined) throw new Error(`${key} で ${button} に当たる点がない`);
            return { x, y };
        };
        return { edge: middleOf(shifted.filter((spot) => !rest.has(spot) && !taken.has(spot))), inner: middleOf(shifted.filter((spot) => rest.has(spot))) };
    }

    for (const [name, label, keys, button, done] of [
        ['子の +', '子', ['ArrowUp', 'ArrowRight'], '#a [data-handle="child"]', /^# 根\n## 子\n\s*### \S+\n$/],
        ['兄弟の +', '子', ['ArrowUp', 'ArrowDown', 'ArrowRight'], '#a [data-handle="sibling"]', /^# 根\n## 子\n\s*## \S+\n$/],
        ['タスクのチェック', '子', ['ArrowUp', 'ArrowDown', 'ArrowRight'], '#a .mdag-editor-task-check', /^# 根\n## \[ \] 子\n$/],
        ['開閉の丸', '根', ['ArrowUp', 'ArrowDown', 'ArrowLeft'], '#a .mdag-fold', null],
    ] as const) {
        test(`@editor ${name}を反応の途中で押して離すと、はみ出した端でも、1 回押したことになる`, async ({ page }) => {
            for (const [key, place] of [...keys.map((key) => [key, 'edge'] as const), [keys[0], 'inner'] as const]) {
                await mount(page, PAIR);
                await clickNode(page, label);
                const { x, y } = (await pushedSpots(page, button, key))[place];
                await page.mouse.move(x, y);
                await pressHere(page);
                await frames(page);
                if (done === null) expect(await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded()), key).toEqual([1]);
                else expect(await sourceOf(page), key).toMatch(done);
                if (button.includes('data-handle')) await expect(page.locator('#a .mdag-editor-name-input[data-for="node"]'), '足したノードの名前の入力').toBeFocused();
            }
        });

        test(`@editor ${name}の、反応ではみ出した端を押しても、離れた所で離したら押したことにしない`, async ({ page }) => {
            await mount(page, PAIR);
            await clickNode(page, label);
            const [key] = keys;
            const { x, y } = (await pushedSpots(page, button, key)).edge;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + STEP[key].x * 40, y + STEP[key].y * 40);
            await page.mouse.up();
            await frames(page);
            expect(await sourceOf(page)).toBe(PAIR);
            expect(await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded())).toEqual([]);
        });
    }

    // 狙いは動く前の絵で付けているので、6px ずれて来た隣の部品を押したことにしない。
    // 元の位置で受けるもの (rest) と、ずれて見えているもの (seen) が違う点を、組ごとに 1 つずつ押す
    const PARTS = { ノード: '.mdag-node', 丸: '.mdag-fold', '子の +': '[data-handle="child"]', '兄弟の +': '[data-handle="sibling"]', 線を引く点: '[data-handle="link"]', チェック: '.mdag-editor-task-check' };
    for (const scale of [1, 0.5]) {
        for (const [label, key] of [['根', 'ArrowUp'], ['根', 'ArrowDown'], ['根', 'ArrowLeft'], ['子', 'ArrowUp'], ['子', 'ArrowDown'], ['子', 'ArrowRight']] as const) {
            test(`@editor 倍率 ${scale} の「${label}」で ${key}: 元の位置にノードか部品があれば、反応の途中で押しても、反応がないときと同じことが起きる`, async ({ page }) => {
                await mount(page, PAIR);
                // 同じページで図を作り直す
                const open = async (): Promise<void> => {
                    await page.evaluate((source) => {
                        const target = window as unknown as MenuWindow;
                        target.isHeld = false;
                        target.editor!.destroy();
                        target.editor = target.editorHarness.editor.mountEditor(document.getElementById('a')!, source, { mode: 'edit', animate: false });
                    }, PAIR);
                    await frames(page);
                    await clickNode(page, label);
                    await page.evaluate((k) => {
                        const { view } = (window as unknown as MenuWindow).editor!;
                        view.zoomBy(k / view.getTransform().k, { x: 300, y: 300 });
                    }, scale);
                    await page.mouse.move(AREA.width - 5, AREA.height - 5);
                    await frames(page);
                };
                // 選んだノードの周りの、画面の 2px ごとの、当たるもの
                const partsAround = (): Promise<Record<string, string>> =>
                    page.evaluate((parts) => {
                        const { x, y, width, height } = document.querySelector('#a .mdag-node[data-selected]')!.getBoundingClientRect();
                        const found: Record<string, string> = {};
                        for (let top = Math.floor(y) - 40; top < y + height + 40; top += 2) {
                            for (let left = Math.floor(x) - 40; left < x + width + 60; left += 2) {
                                const hit = document.elementFromPoint(left, top);
                                const [name, selector] = Object.entries(parts).find(([, selector]) => hit?.closest(selector)) ?? [];
                                if (name !== undefined && selector !== undefined) found[`${left},${top}`] = `${name} ${hit?.closest(selector)?.getAttribute('data-id') ?? ''}`.trim();
                            }
                        }
                        return found;
                    }, PARTS);
                const pressAt = async (spot: string): Promise<unknown> => {
                    const [x = 0, y = 0] = spot.split(',').map(Number);
                    await page.mouse.move(x, y);
                    await pressHere(page);
                    await frames(page);
                    return {
                        source: await sourceOf(page),
                        selected: await selected(page),
                        folded: await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded()),
                        notice: await page.locator('#a .mdag-editor-snackbar').allInnerTexts(),
                    };
                };
                // 反応がないときに押した結果 (押したものごと)
                const plain = new Map<string, unknown>();
                await open();
                const rest = await partsAround();
                await push(page, key);
                const seen = await partsAround();
                const pairs = new Map<string, { name: string; spots: string[] }>();
                // 端の 1px は、当たるかどうかがブラウザの丸めで揺れるので除く
                const isInside = (spot: string, name: string): boolean => {
                    const [x = 0, y = 0] = spot.split(',').map(Number);
                    return [[-2, 0], [2, 0], [0, -2], [0, 2]].every(([dx = 0, dy = 0]) => rest[`${x + dx},${y + dy}`] === name);
                };
                for (const [spot, name] of Object.entries(rest)) {
                    if (seen[spot] === name || !isInside(spot, name)) continue;
                    const pair = `${name}の所に見えている${seen[spot] ?? '何もない所'}`;
                    pairs.set(pair, { name, spots: [...(pairs.get(pair)?.spots ?? []), spot] });
                }
                for (const [pair, { name, spots }] of pairs) {
                    const spot = spots[Math.floor(spots.length / 2)] ?? '';
                    if (!plain.has(name)) {
                        await open();
                        plain.set(name, await pressAt(spot));
                    }
                    await open();
                    await push(page, key);
                    expect(await pressAt(spot), pair).toEqual(plain.get(name));
                }
                expect(pairs.size, '前提: 押した組').toBeGreaterThanOrEqual(3);
            });
        }
    }

    for (const button of ['middle', 'right'] as const) {
        test(`@editor 開閉の丸の元の位置に + が来ているときに、主ボタンでないボタン (${button}) で押しても、何も変わらない`, async ({ page }) => {
            await mount(page, PAIR);
            await clickNode(page, '根');
            await page.evaluate(() => {
                const { view } = (window as unknown as MenuWindow).editor!;
                view.zoomBy(1 / view.getTransform().k, { x: 300, y: 300 });
            });
            await frames(page);
            const spot = await page.evaluate(() => {
                const { x, y, width, height } = document.querySelector('#a .mdag-fold')!.getBoundingClientRect();
                return { x: x + width / 2, y: y + height / 2 };
            });
            await page.mouse.move(spot.x, spot.y);
            await push(page, 'ArrowDown');
            expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-handle]') !== null, spot), '前提: + が来ている').toBe(true);
            await page.mouse.down({ button });
            await page.mouse.up({ button });
            await frames(page);
            expect(await sourceOf(page)).toBe(PAIR);
            expect(await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded())).toEqual([]);
        });
    }

    test('@editor 反応で動いて空いた、ノードの元の位置の端をつかんでも、付け替えられ、文字は選ばれない', async ({ page }) => {
        await mount(page, LR);
        await clickNode(page, 'テスト');
        const box = (await boxes(page))['テスト'];
        if (!box) throw new Error('箱がない');
        await push(page, 'ArrowDown');
        const spot = { x: box.x + box.width / 2, y: box.y + DISTANCE / 2 };
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.mdag-node') === null, spot), '前提: ノードが動いて空いている').toBe(true);
        await page.mouse.move(spot.x, spot.y);
        await page.mouse.down();
        const to = await centerOf(page, '設計');
        await page.mouse.move(to.x, to.y, { steps: 3 });
        await expect(page.locator('#a .mdag-editor-ghost')).toContainText('テスト');
        expect(await page.evaluate(() => String(document.getSelection()))).toBe('');
        await page.mouse.up();
        expect(await sourceOf(page), '付け替わった').toMatch(/## 設計\n(- \S+\n)+- テスト\n\s+- 単体\n/);
    });

    test('@editor 縮めた図で、ずれて来た + の下にあるノードを、反応の途中でつかんで付け替えられる', async ({ page }) => {
        // 反応の途中で、「画面」の元の位置の箱の中にあって、+ に当たる点
        const coveredSpot = (page: Page): Promise<Spot> =>
            page.evaluate(() => {
                const { view } = (window as unknown as MenuWindow).editor!;
                const id = view.getDocument()?.parsed.nodes.find((node) => node.refText === '画面')?.id ?? 0;
                const area = document.querySelector('#a')!.getBoundingClientRect();
                const box = view.nodeRects([id]).get(id)!;
                for (let y = Math.ceil(area.y + box.y); y < area.y + box.y + box.height; y += 1) {
                    for (let x = Math.ceil(area.x + box.x); x < area.x + box.x + box.width; x += 1) if (document.elementFromPoint(x, y)?.closest('[data-handle]')) return { x, y };
                }
                throw new Error('ノードの上に + が来ていない');
            });
        const drop = async (key: ArrowKey | null): Promise<string> => {
            await mount(page, LR);
            await clickNode(page, '画面');
            await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.zoomBy(0.35, { x: 300, y: 300 }));
            await frames(page);
            if (key !== null) await push(page, key);
            const spot = key === null ? await centerOf(page, '画面') : await coveredSpot(page);
            await page.mouse.move(spot.x, spot.y);
            await page.mouse.down();
            const to = await centerOf(page, 'テスト');
            await page.mouse.move(to.x, to.y, { steps: 3 });
            await expect(page.locator('#a .mdag-editor-ghost')).toContainText('画面');
            await page.mouse.up();
            return sourceOf(page);
        };
        const plain = await drop(null);
        expect(plain, '前提: 付け替わった').not.toBe(LR);
        expect(await drop('ArrowUp')).toBe(plain);
    });

    // 指の押下は、離すまで押した相手に届き続ける。クリックだけは、離した所に見えているものへ届く
    test.describe('指で', () => {
        test.use({ hasTouch: true });

        for (const [name, label, key, button, done] of [
            ['子の +', '子', 'ArrowRight', '#a [data-handle="child"]', /^# 根\n## 子\n\s*### \S+\n$/],
            ['タスクのチェック', '子', 'ArrowDown', '#a .mdag-editor-task-check', /^# 根\n## \[ \] 子\n$/],
            ['開閉の丸', '根', 'ArrowUp', '#a .mdag-fold', null],
        ] as const) {
            test(`@editor ${name}の、反応ではみ出した端をたたいても、1 回押したことになり、下にあるものは選ばれない`, async ({ page, browserName }) => {
                test.skip(browserName !== 'chromium', 'playwright の touchscreen.tap が押下から click までを出すのは chromium だけ');
                for (const place of ['edge', 'inner'] as const) {
                    await mount(page, PAIR);
                    await clickNode(page, label);
                    const { x, y } = (await pushedSpots(page, button, key))[place];
                    await page.touchscreen.tap(x, y);
                    if (done === null) await expect.poll(() => page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded()), place).toEqual([1]);
                    else await expect.poll(() => sourceOf(page), place).toMatch(done);
                    await frames(page);
                    expect(await selected(page), place).not.toBe('edge');
                }
            });
        }
    });

    test('@editor macOS で、反応ではみ出した + の端を Ctrl+クリックしても、子を足さない', async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'webkit と firefox は、合成した Ctrl+クリックで click も出す');
        await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
        await mount(page, PAIR);
        await clickNode(page, '子');
        const { x, y } = (await pushedSpots(page, '#a [data-handle="child"]', 'ArrowRight')).edge;
        await page.mouse.move(x, y);
        await page.keyboard.down('Control');
        await pressHere(page);
        await page.keyboard.up('Control');
        await frames(page);
        expect(await sourceOf(page)).toBe(PAIR);
    });

    test('@editor 反応ではみ出した丸を押したまま Markdown が差し替わったら、離しても新しい図の枝を閉じない', async ({ page }) => {
        await mount(page, PAIR);
        await clickNode(page, '根');
        const { x, y } = (await pushedSpots(page, '#a .mdag-fold', 'ArrowUp')).edge;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.evaluate(() => (window as unknown as MenuWindow).editor!.setSource('# 別の図\n## 甲\n- 乙\n## 丙\n'));
        await page.mouse.up();
        await frames(page);
        expect(await page.evaluate(() => (window as unknown as MenuWindow).editor!.view.getFolded())).toEqual([]);
    });

    test.describe('ノードの中の部品', () => {
        const NODE = md(['---', 'markdag: {}', '---', '# 根', '- [ ] 長めの名前の子 #area:web', '    > 詳細の文']);
        const LABEL = '長めの名前の子';

        for (const [name, part, expectPressed] of [
            ['チェック', '.mdag-content svg', async (page: Page) => expect.poll(() => sourceOf(page)).toContain('- [x] 長めの名前の子')],
            ['詳細の印', '.mdag-note-mark', async (page: Page) => expect.poll(() => page.evaluate(() => (window as unknown as { pressedParts: string[] }).pressedParts)).toEqual(['mdag-note-mark'])],
            ['タグ', '.mdag-tag', async (page: Page) => expect(page.locator('#a .mdag-editor-tag-panel')).toBeVisible()],
        ] as const) {
            test(`@editor ${name}を反応の途中で押して離すと、はみ出した端でも、1 回押したことになる`, async ({ page }) => {
                await mount(page, NODE);
                const box = (await boxes(page))[LABEL];
                if (!box) throw new Error('箱がない');
                await page.mouse.click(box.x + 40, box.y + 8);
                expect(await selected(page)).toBe(LABEL);
                await page.mouse.move(AREA.width - 5, AREA.height - 5);
                await expect(page.locator('#a .mdag-popover')).toBeHidden();
                const { x, y } = (await pushedSpots(page, `#a .mdag-node[data-id="2"] ${part}`, 'ArrowDown')).edge;
                await page.evaluate(() => {
                    const target = window as unknown as { pressedParts: string[] };
                    target.pressedParts = [];
                    document.addEventListener('click', (event) => target.pressedParts.push((event.target as Element).getAttribute('class') ?? ''), { capture: true });
                });
                await page.mouse.move(x, y);
                await pressHere(page);
                await expectPressed(page);
            });
        }
    });

    test('@editor 反応ではみ出した丸を押して、アプリが開閉を断っても、何もない所のクリックはアプリに届かない', async ({ page }) => {
        await mount(page, PAIR);
        await page.evaluate(() => {
            const target = window as unknown as MenuWindow & { asked: string[] };
            target.asked = [];
            target.editor!.view.addHooks({
                beforeFold: () => {
                    target.asked.push('開閉');
                    return false;
                },
                onCanvasClick: () => void target.asked.push('何もない所'),
            });
        });
        const asked = (): Promise<string[]> => page.evaluate(() => (window as unknown as { asked: string[] }).asked);
        await clickNode(page, '根');
        const { x, y } = (await pushedSpots(page, '#a .mdag-fold', 'ArrowLeft')).edge;
        await page.mouse.move(x, y);
        await pressHere(page);
        await frames(page);
        expect(await asked()).toEqual(['開閉']);
        expect(await selected(page)).toBe('根');
        // 次のクリックは、いつもどおり届く
        await page.mouse.click(AREA.width - 20, AREA.height - 20);
        expect(await asked()).toEqual(['開閉', '何もない所']);
        expect(await selected(page)).toBe('none');
    });

    // 押したあとに図が変わらなければ、ボタンは残るので、2 回届けば 2 回数える
    test('@editor 反応の途中で押して離したことは、はみ出した端でも、元の位置でも当たる所でも、1 回だけ届く', async ({ page }) => {
        for (const place of ['edge', 'inner'] as const) {
            await mount(page, PAIR);
            await page.evaluate(() => {
                const target = window as unknown as MenuWindow & { asked: number };
                target.asked = 0;
                target.editor!.view.addHooks({
                    beforeFold: () => {
                        target.asked += 1;
                        return false;
                    },
                });
            });
            await clickNode(page, '根');
            const { x, y } = (await pushedSpots(page, '#a .mdag-fold', 'ArrowLeft'))[place];
            await page.mouse.move(x, y);
            await pressHere(page);
            await frames(page);
            expect(await page.evaluate(() => (window as unknown as MenuWindow & { asked: number }).asked), place).toBe(1);
        }
    });

    test('@editor 反応が終わったあとは、+ の端を押して、少しでも外れた所で離したら押したことにしない', async ({ page }) => {
        await mount(page, PAIR);
        await clickNode(page, '子');
        await page.keyboard.press('ArrowRight');
        expect(await pushed(page)).toHaveLength(1);
        await expect.poll(() => running(page)).toBe(0);
        const button = '#a [data-handle="child"]';
        const hits = new Set(await hitsOf(page, button));
        const edge = [...hits].map((spot) => spot.split(',').map(Number)).find(([x, y]) => x !== undefined && y !== undefined && !hits.has(`${x + 2},${y}`));
        const [x, y] = edge ?? [];
        if (x === undefined || y === undefined) throw new Error('+ の右の端がない');
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 2, y);
        await page.mouse.up();
        await frames(page);
        expect(await sourceOf(page)).toBe(PAIR);
    });
});
