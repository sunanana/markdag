// 矢印キーにかかわる図の状態のときに、図の見え方 (パン、ズーム、枝の開閉)、編集 (X、名前の変更、削除)、ドキュメント (元に戻す、外からの差し替え)、
// モード (閲覧、検索、図の片付け) が変わるか、時間がたつと、どうなるか。
// 状態を起こしてから出来事を 1 つ起こし、選択、コンテキストメニュー、行き先がないときの反応、閉じた枝、表示位置、Markdown を見る。
// 反応で動く量と長さ、光る辺の形は反応のテストが見るので、ここでは、残っていないことと、部品が元の位置にあることだけを見る。
// ビルドした配布物の図で動かす。先に npm run build
import { expect, test, type Page } from '@playwright/test';
import {
    AREA,
    clickNode,
    documentOf,
    enter,
    evaluateEditor,
    foldOnly,
    isSettled,
    look,
    mountFigure,
    nodeId,
    releaseReactions,
    REPLACED,
    spotOf,
    startedReactions,
    STATES,
    type Look,
    type State,
    type StateName,
    type StateWindow,
} from './arrow-states';

type Options = Parameters<typeof enter>[2];

const SOURCE = documentOf();
// バック は初めからタスク。X で記号が外れる
const BACK_WITHOUT_TASK = SOURCE.replace('- [ ] バック', '- バック');
// 反応のいちばん遠い所に着く時刻 (ms) と、そのときの画面の px
const FARTHEST = 84;
const DISTANCE = 6;

// 状態を起こしたときの見え方。起こせていないまま通らないように、いつも確かめる
const STARTS: Record<StateName, Partial<Look>> = {
    何も選んでいない: { selection: 'none', hasMenu: false },
    '1 つ選んでいる': { selection: 'バック', hasMenu: true },
    '2 つ選んでいる': { selection: '競合の比較+バック', hasMenu: true },
    グループを選んでいる: { selection: 'group', hasMenu: true },
    線を選んでいる: { selection: 'edge', hasMenu: false },
    図の外のノードを選んでいる: { selection: 'バック' },
    閉じた枝のノードを選んでいる: { selection: '実装', folded: ['実装'] },
    '閉じた枝のノードを選んでいて、子の側に何もない': { selection: 'テスト' },
    薄くしたノードを選んでいる: { selection: 'バック' },
    名前が空の項目を選んでいる: { selection: '(空)', hasMenu: false },
    反応の途中: { selection: 'バック', hasMenu: true, reaction: 'moving' },
    押し続けの途中: { selection: 'バック', hasMenu: false, reaction: 'moving' },
    ドラッグの途中: { selection: 'バック', isDragging: true },
    配置の動きの途中: { selection: 'バック', folded: ['設計'], reaction: 'none' },
    反応を待っている: { selection: 'バック', folded: ['設計'], reaction: 'none' },
    メニューを隠している: { selection: 'バック', hasMenu: false },
    動きを減らす設定: { selection: 'バック', hasMenu: true },
    来た道がある: { selection: '実装', hasMenu: false },
    辺が光っている途中: { selection: 'バック', hasMenu: true, reaction: 'light' },
};

let errors: string[] = [];

test.beforeEach(({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
});
test.afterEach(() => {
    expect(errors, 'ページのエラー').toEqual([]);
});

// 配置の動きの途中で時計を止めてあるページ
const stopped = new WeakSet<Page>();

// 2 コマ待つ。止めた時計は進める (配置の動きはまだ終わらない)
async function frames(page: Page): Promise<void> {
    if (stopped.has(page)) await page.clock.runFor(40);
    else await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

// 図に見えているもの。知らせの文は、書いてある所だけで見る
const seen = async (page: Page): Promise<Look> => ({ ...(await look(page)), snackbar: '' });

// 前から changes の所だけが変わり、少し待っても、ほかは前のまま
async function expectLook(page: Page, before: Look, changes: Partial<Look>, message: string): Promise<void> {
    const expected = { ...before, ...changes };
    await expect.poll(() => seen(page), message).toEqual(expected);
    await frames(page);
    expect(await seen(page), `${message} (2 コマあと)`).toEqual(expected);
}

// 押したままのキーとボタンを離し、図を開き直して状態を起こす
async function begin(page: Page, name: StateName, options: Options = {}): Promise<Look> {
    await page.keyboard.up('ArrowDown');
    await page.mouse.up();
    await enter(page, name, options);
    const { isMoving = false }: State = STATES[name];
    if (isMoving) stopped.add(page);
    else stopped.delete(page);
    const before = await seen(page);
    expect(before, `前提: ${name}`).toMatchObject(STARTS[name]);
    return before;
}

// バック の箱と下線と、重ねた部品の、配置で決まる箱の上の辺からの縦のずれ (画面の px)。反応で動いている間は、押した向きの分だけ大きい
const offsets = (page: Page): Promise<Record<string, number>> =>
    page.evaluate(() => {
        const container = document.getElementById('a');
        const view = (window as unknown as StateWindow).editor?.view;
        const id = view?.getDocument()?.parsed.nodes.find(({ refText }) => refText === 'バック')?.id;
        const rect = id === undefined ? undefined : view?.nodeRects([id]).get(id);
        if (!container || !rect) throw new Error('「バック」の箱がない');
        const top = container.getBoundingClientRect().top + rect.y;
        const found: Record<string, number> = {};
        for (const [name, selector] of [
            ['箱', `.mdag-node[data-id="${id}"] .mdag-box`],
            ['下線', `.mdag-underline[data-id="${id}"], [data-id="${id}"] .mdag-underline`],
            ['子の +', '[data-handle="child"]'],
            ['兄弟の +', '[data-handle="sibling"]'],
            ['線を引く点', '[data-handle="link"]'],
        ] as const) {
            const box = container.querySelector(selector)?.getBoundingClientRect();
            if (box && box.width > 0) found[name] = box.top - top;
        }
        return found;
    });

// 反応の途中の状態を、いちばん遠くまで動いた所で留める。base は、動く前の部品の位置
async function beginPushed(page: Page, name: StateName, options: Options = {}): Promise<{ before: Look; base: Record<string, number> }> {
    const before = await begin(page, name, options);
    // 図は、部品を置き直すときに動きを外して付け直す。まだ始まっていない動きは初めから付け直すので、始まってから時刻を替える
    await frames(page);
    const base = await offsets(page);
    await page.evaluate((at) => {
        for (const animation of (window as unknown as StateWindow).reactions()) animation.currentTime = at;
    }, FARTHEST);
    const moved = await offsets(page);
    const distance = before.reaction === 'moving' ? DISTANCE : 0;
    for (const [part, top] of Object.entries(base)) expect((moved[part] ?? 0) - top, `前提: ${part}の動き`).toBeCloseTo(distance, 1);
    return { before, base };
}

// バック と、まだ出ている部品が、反応の前と同じ位置にある
async function expectInPlace(page: Page, base: Record<string, number>, parts: readonly string[] = Object.keys(base)): Promise<void> {
    const after = await offsets(page);
    expect(after).toHaveProperty('箱');
    for (const part of parts) if (part in after) expect(after[part], `${part}の位置`).toBeCloseTo(base[part] ?? 0, 1);
}

// 枝の丸を押して、開くか閉じる。マウスカーソルも動く
async function pressCircle(page: Page, label: string): Promise<void> {
    const box = await page.locator(`#a circle.mdag-fold[data-id="${await nodeId(page, label)}"]`).boundingBox();
    if (!box) throw new Error(`「${label}」の丸がない`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

// どちらも、マウスカーソルの座標は変わらない
const panBy = (page: Page, dx: number, dy: number): Promise<void> => page.evaluate(({ dx, dy }) => (window as unknown as StateWindow).editor?.view.panBy(dx, dy), { dx, dy });
const pan = (page: Page): Promise<void> => panBy(page, -30, 40);
const zoom = (page: Page): Promise<void> => page.mouse.wheel(0, 40);

// 図を動かすと、反応が残っていれば消え、ほかは表示位置だけが変わる
async function expectOnlyFigureMoves(page: Page, before: Look, move: (page: Page) => Promise<void>, message: string): Promise<Look> {
    await move(page);
    await expect.poll(async () => (await seen(page)).transform, message).not.toEqual(before.transform);
    await frames(page);
    const { transform } = await seen(page);
    await expectLook(page, before, { reaction: 'none', transform }, message);
    return { ...before, reaction: 'none', transform };
}

async function expectPanAndZoom(page: Page, before: Look): Promise<void> {
    const zoomed = await expectOnlyFigureMoves(page, before, zoom, 'ズーム');
    expect(zoomed.transform.k, 'ズームの倍率').not.toBe(before.transform.k);
    const panned = await expectOnlyFigureMoves(page, zoomed, pan, 'パン');
    expect(panned.transform.k, 'パンの倍率').toBe(zoomed.transform.k);
}

// 矢印キーを押して、選んだノードを確かめる
async function expectArrow(page: Page, key: 'ArrowRight' | 'ArrowUp' | 'ArrowDown', label: string, message: string): Promise<void> {
    await page.keyboard.press(key);
    expect((await seen(page)).selection, message).toBe(label);
}

// 見えている、ノードの名前
const labels = (page: Page): Promise<string[]> => evaluateEditor(page, ({ view }) => view.getDocument()?.parsed.nodes.map(({ refText }) => refText) ?? []);

// Delete を押すと、gone のノードだけが消え、最初に消したノードの親を選ぶ
async function expectDeleted(page: Page, gone: readonly string[], selection: string): Promise<void> {
    const all = await labels(page);
    await page.keyboard.press('Delete');
    await expect.poll(() => labels(page), '残ったノード').toEqual(all.filter((label) => !gone.includes(label)));
    await frames(page);
    expect(await seen(page), '消したあと').toMatchObject({ selection, reaction: 'none', isDragging: false });
}

const nameInput = (page: Page) => page.locator('#a .mdag-editor-name-input');

// Enter で名前の入力を開き、名前を変えて決める
async function rename(page: Page, name: string): Promise<void> {
    await page.keyboard.press('Enter');
    await expect(nameInput(page)).toBeVisible();
    await nameInput(page).fill(name);
    await page.keyboard.press('Enter');
    await expect(nameInput(page)).toBeHidden();
}

const selectionOf = (page: Page) => evaluateEditor(page, (editor) => editor.getSelection());

// ノードを選んで X を押し、選択を外しておく。元に戻すと、X を押す前の Markdown と選択になる
const turnTask =
    (label: string) =>
    async (page: Page): Promise<void> => {
        await expect.poll(() => isSettled(page), '配置が終わる').toBe(true);
        await clickNode(page, label);
        await page.keyboard.press('x');
        await page.keyboard.press('Escape');
        await expect.poll(() => isSettled(page), '書き換えたあとの配置が終わる').toBe(true);
    };
const undo = (page: Page): Promise<void> => page.keyboard.press('ControlOrMeta+z');

// 聞き取り の名前だけが変わったドキュメントに、外から差し替える
async function replace(page: Page): Promise<void> {
    await page.evaluate((source) => void (window as unknown as StateWindow).editor?.setSource(source), REPLACED);
    await expect(page.locator('#a .mdag-node', { hasText: '聞き取りの準備' }), '描き直した図').toBeVisible();
}

// 閲覧へ切り替えられる図を、編集で開いて状態を起こす
const SWITCHABLE: Options = { mode: 'switch', before: (page) => evaluateEditor(page, (editor) => void editor.setMode('edit')) };
const setMode = (page: Page, mode: 'view' | 'edit'): Promise<boolean> =>
    page.evaluate((mode) => (window as unknown as StateWindow).editor?.setMode(mode) ?? false, mode);

// 閲覧にすると選択もメニューも反応もなくなり、編集に戻しても、選択はないまま
async function expectViewMode(page: Page, before: Look): Promise<void> {
    expect(await setMode(page, 'view'), '閲覧に切り替える').toBe(true);
    await expect.poll(() => seen(page), '閲覧').toMatchObject({ mode: 'view', selection: 'none', hasMenu: false, reaction: 'none', isDragging: false, folded: before.folded, source: before.source });
    expect(await setMode(page, 'edit'), '編集に戻す').toBe(true);
    await frames(page);
    expect(await seen(page), '編集に戻したあと').toMatchObject({ mode: 'edit', selection: 'none', hasMenu: false });
}

const isSearchFocused = (page: Page): Promise<boolean> => page.evaluate(() => document.activeElement?.closest('.mdag-search') != null);

// 検索バーが開いてフォーカスが移り、ほかは前のまま。反応は残らない
async function expectSearch(page: Page, before: Look): Promise<void> {
    await page.keyboard.press('ControlOrMeta+f');
    await expectLook(page, before, { reaction: 'none', hasSearch: true }, '検索を開いたあと');
    expect(await isSearchFocused(page), '検索の入力欄のフォーカス').toBe(true);
}

// 図も、図に重ねたものも、動いているものも残らない
async function expectDestroyed(page: Page): Promise<void> {
    await evaluateEditor(page, (editor) => editor.destroy());
    await frames(page);
    expect(await seen(page), '片付けたあと').toMatchObject({ mode: 'none', hasMenu: false, reaction: 'none', isDragging: false, hasNameInput: false });
    await expect(page.locator('#a [class^="mdag-"]'), '残った要素').toHaveCount(0);
}

// 押し続けたキーの、続きの keydown を届ける。図がキーを受けた (ブラウザの既定の動きを止めた) かを返す
async function keepHolding(page: Page): Promise<boolean | null> {
    const read = (): Promise<boolean | null> => page.evaluate(() => (window as unknown as StateWindow).isDefaultPrevented);
    await page.evaluate(() => void ((window as unknown as StateWindow).isDefaultPrevented = null));
    await page.keyboard.down('ArrowDown');
    await expect.poll(read, '続きの keydown が届く').not.toBeNull();
    return read();
}

// 配置の動きを終わりまで進めても、反応は 1 度も出ない
async function expectNoReactionAfterMoving(page: Page): Promise<void> {
    await page.clock.runFor(2000);
    expect(await isSettled(page), '配置の動きが終わったか').toBe(true);
    expect(await startedReactions(page), '出た反応').toEqual([]);
}

// 何も選んでいないところから、カーソルを置いた 実装 を矢印キーで選んで → を押す。来た道を覚えていれば バック へ戻り、忘れていれば上の フロント へ動く
// (2 つとも線の先で正面にあり、すき間 68 と、中心のずれ 13 が同じなので、上にあるほう)
async function expectForgotten(page: Page): Promise<void> {
    expect((await seen(page)).selection, '前提: 何も選んでいない').toBe('none');
    const { x, y } = await spotOf(page, '実装');
    await page.mouse.move(x, y);
    await page.locator('#a').focus();
    await expectArrow(page, 'ArrowRight', '実装', 'カーソルにいちばん近いノード');
    await expectArrow(page, 'ArrowRight', 'フロント', '来た道を忘れたあとの →');
}

test.describe('図の見え方', () => {
    // shown は、開閉しても選んだものが見えている枝。hiding は、閉じると選んだものが隠れる枝で、left はそのあとの選択
    for (const { state, shown, hiding, left } of [
        { state: '1 つ選んでいる', shown: '設計', hiding: '実装', left: 'none' },
        { state: '2 つ選んでいる', shown: '設計', hiding: '実装', left: '競合の比較' },
        { state: 'グループを選んでいる', shown: 'テスト', hiding: '企画', left: 'none' },
        { state: '線を選んでいる', shown: '設計', hiding: '企画', left: 'none' },
        { state: '薄くしたノードを選んでいる', shown: '設計', hiding: '実装', left: 'none' },
        { state: '動きを減らす設定', shown: '設計', hiding: '実装', left: 'none' },
    ] as const) {
        test(`@editor ${state}: パンとズームと、選んだものが見えたままの枝の開閉では選択が変わらず、隠れたものは選択から外れる`, async ({ page }) => {
            await expectPanAndZoom(page, await begin(page, state));

            const before = await begin(page, state);
            await pressCircle(page, shown);
            await expectLook(page, before, { folded: [shown] }, `「${shown}」を閉じたあと`);
            await pressCircle(page, shown);
            await expectLook(page, before, {}, `「${shown}」を開いたあと`);

            await begin(page, state);
            await pressCircle(page, hiding);
            await expect.poll(() => seen(page), `「${hiding}」を閉じたあと`).toMatchObject({ selection: left, folded: [hiding], ...(left === 'none' && { hasMenu: false }) });
        });
    }

    test('@editor 何も選んでいない: パンとズームでは図だけが動き、枝の開閉では枝だけが開閉する', async ({ page }) => {
        await expectPanAndZoom(page, await begin(page, '何も選んでいない'));
        const before = await begin(page, '何も選んでいない');
        await pressCircle(page, '設計');
        await expectLook(page, before, { folded: ['設計'] }, '閉じたあと');
        await pressCircle(page, '設計');
        await expectLook(page, before, {}, '開いたあと');
    });

    test('@editor 1 つ選んでいる: 次の行き先は、パンとズームでは変わらず、枝を開閉すると、そのあとの配置で決まる', async ({ page }) => {
        const before = await begin(page, '1 つ選んでいる');
        await expectPanAndZoom(page, before);
        await expectArrow(page, 'ArrowUp', 'フロント', '図を動かしたあとの ↑');

        // API の ↓ は、正面の フロント (すき間 33)。実装 を閉じると、左下の テスト が ((28 + 9 × 2) × 1.5 = 68) いちばん近い。
        // 右下の 単体 は、ほぼ真横で (11 + 32 × 2) × 3 = 229
        await begin(page, '1 つ選んでいる');
        await clickNode(page, 'API');
        await expectArrow(page, 'ArrowDown', 'フロント', '閉じる前の ↓');
        await clickNode(page, 'API');
        const chosen = await seen(page);
        expect(chosen).toMatchObject({ selection: 'API', hasMenu: true });
        await pressCircle(page, '実装');
        await expectLook(page, chosen, { folded: ['実装'] }, '「実装」を閉じたあと');
        await expectArrow(page, 'ArrowDown', 'テスト', '閉じたあとの ↓');
    });

    test('@editor 図の外のノードを選んでいる: 図を動かして見えてきても、枝を開閉しても選択はそのままで、図は選んだノードへ動かない', async ({ page }) => {
        const outside = await begin(page, '図の外のノードを選んでいる');
        expect((await spotOf(page, 'バック')).y, '前提: 図の外').toBeGreaterThan(AREA.height);
        const panned = await expectOnlyFigureMoves(page, outside, (page) => panBy(page, 0, -500), 'パン');
        expect((await spotOf(page, 'バック')).y, '見えてきた').toBeLessThan(AREA.height);
        await expectOnlyFigureMoves(page, panned, zoom, 'ズーム');

        const before = await begin(page, '図の外のノードを選んでいる');
        await pressCircle(page, '設計');
        await expectLook(page, before, { folded: ['設計'] }, '「設計」を閉じたあと');
        expect((await spotOf(page, 'バック')).y, '図の外のまま').toBeGreaterThan(AREA.height);

        await begin(page, '図の外のノードを選んでいる');
        await foldOnly(page, '実装');
        await expect.poll(() => seen(page), '「実装」を閉じたあと').toMatchObject({ selection: 'none', hasMenu: false });
    });

    test('@editor 閉じた枝のノードを選んでいる: 丸を押して開いても選択はそのままで、→ で出てきた子へ動く。上の枝を閉じると選択が外れる', async ({ page }) => {
        await expectPanAndZoom(page, await begin(page, '閉じた枝のノードを選んでいる'));

        const before = await begin(page, '閉じた枝のノードを選んでいる');
        await pressCircle(page, '実装');
        await expectLook(page, before, { folded: [] }, '開いたあと');
        await expectArrow(page, 'ArrowRight', 'フロント', '開いたあとの →');

        // 企画 の丸は、実装 のメニューの下に隠れていて押せない
        await begin(page, '閉じた枝のノードを選んでいる');
        await foldOnly(page, '実装', '企画');
        await expect.poll(() => seen(page), '「企画」を閉じたあと').toMatchObject({ selection: 'none', hasMenu: false });
    });

    for (const { state, hiding } of [
        { state: '名前が空の項目を選んでいる', hiding: 'テスト' },
        { state: 'メニューを隠している', hiding: '実装' },
    ] as const) {
        test(`@editor ${state}: パンとズームとマウスカーソルが動かない開閉ではメニューを隠したままで、丸を押しに行くと出る。隠れると選択が外れる`, async ({ page }) => {
            await expectPanAndZoom(page, await begin(page, state));

            const before = await begin(page, state);
            await foldOnly(page, '設計');
            await expectLook(page, before, { folded: ['設計'] }, 'マウスカーソルを動かさずに閉じたあと');
            await pressCircle(page, '設計');
            await expectLook(page, before, { folded: [], hasMenu: true }, '丸を押して開いたあと');

            await begin(page, state);
            await foldOnly(page, hiding);
            await expect.poll(() => seen(page), `「${hiding}」を閉じたあと`).toMatchObject({ selection: 'none', hasMenu: false });
            await page.mouse.move(AREA.width / 2, AREA.height / 2);
            await frames(page);
            expect(await seen(page), 'マウスカーソルを動かしたあと').toMatchObject({ selection: 'none', hasMenu: false });
        });
    }

    for (const { state, fold } of [
        { state: '反応の途中', fold: pressCircle },
        { state: '辺が光っている途中', fold: foldOnly },
    ] as const) {
        test(`@editor ${state}: 図を動かすか枝を開閉すると、反応をすぐやめて元の位置に戻る。選んだノードが隠れると選択も外れる`, async ({ page }) => {
            for (const [name, move] of [['パン', pan], ['ズーム', zoom]] as const) {
                const { before, base } = await beginPushed(page, state);
                await expectOnlyFigureMoves(page, before, move, name);
                await expectInPlace(page, base, name === 'パン' ? undefined : ['箱']);
            }

            const { before, base } = await beginPushed(page, state);
            await fold(page, '設計');
            await expectLook(page, before, { reaction: 'none', folded: ['設計'] }, '「設計」を閉じたあと');
            await expectInPlace(page, base);

            await beginPushed(page, state);
            await foldOnly(page, '実装');
            await expect.poll(() => seen(page), '「実装」を閉じたあと').toMatchObject({ selection: 'none', hasMenu: false, reaction: 'none' });
        });
    }

    test('@editor 押し続けの途中: 図を動かすと反応をやめ、続きでは出さない。枝を閉じて選択が外れると、続きはカーソルにいちばん近いノードを選ぶ', async ({ page }) => {
        const { before, base } = await beginPushed(page, '押し続けの途中');
        const panned = await expectOnlyFigureMoves(page, before, pan, 'パン');
        await expectInPlace(page, base);
        expect(await keepHolding(page), '続きのキーは図が受ける').toBe(true);
        await expectLook(page, panned, {}, '押し続けの続き');
        expect(await startedReactions(page), '続きで出た反応').toEqual([]);
        await expectOnlyFigureMoves(page, panned, zoom, 'ズーム');
        await keepHolding(page);
        await frames(page);
        expect(await startedReactions(page), 'ズームのあとの続きで出た反応').toEqual([]);

        await beginPushed(page, '押し続けの途中');
        await pressCircle(page, '実装');
        await expect.poll(() => seen(page), '「実装」を閉じたあと').toMatchObject({ selection: 'none', hasMenu: false, reaction: 'none' });
        await keepHolding(page);
        expect(await seen(page), '続きの ↓').toMatchObject({ selection: '実装', folded: ['実装'] });
    });

    test('@editor 押し続けの途中: 枝を開くと反応をやめて開き、行き先ができれば、続きで動く', async ({ page }) => {
        // 検証 は左へ離れていて、バック の ↓ では選べない。開くと、中のノードが バック の真下に来る
        await page.keyboard.up('ArrowDown');
        await mountFigure(page, ['# 企画', '## 実装の進め方をまとめる', '- フロント', '- バック', '## 検証', '- 単体の確認と結合の確認', ''].join('\n'));
        stopped.delete(page);
        await foldOnly(page, '検証');
        await page.evaluate(() => void ((window as unknown as StateWindow).isHeld = true));
        await clickNode(page, 'フロント');
        await page.keyboard.down('ArrowDown');
        await keepHolding(page);
        const before = await seen(page);
        expect(before, '前提: 端に着いて反応が出た').toMatchObject({ selection: 'バック', folded: ['検証'], reaction: 'moving' });
        await pressCircle(page, '検証');
        await expect.poll(() => seen(page), '開いたあと').toMatchObject({ selection: 'バック', folded: [], reaction: 'none' });
        await keepHolding(page);
        expect((await seen(page)).selection, '続きの ↓').toBe('単体の確認と結合の確認');
    });

    test('@editor ドラッグの途中: 図を動かすと続いたままカーソルの下の相手が変わり、枝の開閉では続く。つかんだノードが隠れるとやめる', async ({ page }) => {
        const targets = page.locator('#a .mdag-node[data-drop-target]');
        let before = await begin(page, 'ドラッグの途中');
        const { x, y } = await spotOf(page, 'バック');
        // ドラッグは バック の真ん中から右へ 30px、下へ 60px 動かした所にある
        const cursor = { x: x + 30, y: y + 60 };
        await expect(targets, '前提: 何もない所の上').toHaveCount(0);
        for (const label of ['テスト', '設計']) {
            const spot = await spotOf(page, label);
            before = await expectOnlyFigureMoves(page, before, (page) => panBy(page, cursor.x - spot.x, cursor.y - spot.y), `「${label}」をカーソルの下へ`);
            await expect(targets, 'カーソルの下の相手').toContainText([label]);
        }

        before = await begin(page, 'ドラッグの途中');
        await foldOnly(page, '設計');
        await expectLook(page, before, { folded: ['設計'] }, '「設計」を閉じたあと');

        await begin(page, 'ドラッグの途中');
        await foldOnly(page, '実装');
        await expect.poll(() => seen(page), '「実装」を閉じたあと').toMatchObject({ selection: 'none', isDragging: false });
    });

    for (const state of ['配置の動きの途中', '反応を待っている'] as const) {
        test(`@editor ${state}: 図を動かしても配置の動きは続き、枝を開閉すると新しい配置へ動き、隠れると選択が外れる。反応は出ない`, async ({ page }) => {
            const goalOf = (): Promise<number | undefined> =>
                page.evaluate((id) => (window as unknown as StateWindow).editor?.view.nodeRects([id], { settled: true }).get(id)?.y, backId);
            for (const move of [pan, zoom]) {
                const before = await begin(page, state);
                await expectOnlyFigureMoves(page, before, move, '図を動かしたあと');
                expect(await isSettled(page), '動きは続いている').toBe(false);
                await expectNoReactionAfterMoving(page);
            }

            const before = await begin(page, state);
            const backId = await nodeId(page, 'バック');
            const goal = await goalOf();
            await foldOnly(page, '設計', 'テスト');
            await expectLook(page, before, { folded: ['設計', 'テスト'] }, '「テスト」も閉じたあと');
            expect(await goalOf(), '新しい配置').not.toBe(goal);
            expect(await isSettled(page), '新しい配置へ動いている').toBe(false);
            await expectNoReactionAfterMoving(page);

            await begin(page, state);
            await foldOnly(page, '設計', '実装');
            await expect.poll(() => seen(page), '「実装」も閉じたあと').toMatchObject({ selection: 'none', hasMenu: false });
            await expectNoReactionAfterMoving(page);
        });
    }

    test('@editor 来た道がある: 図を動かしても、ほかの枝を開閉しても忘れない。来たノードが隠れていれば、いちばん近いノードへ動く', async ({ page }) => {
        await expectPanAndZoom(page, await begin(page, '来た道がある'));
        await expectArrow(page, 'ArrowRight', 'バック', '図を動かしたあとの →');

        await begin(page, '来た道がある');
        await foldOnly(page, '設計');
        await expectArrow(page, 'ArrowRight', 'バック', '「設計」を閉じたあとの →');

        // 実装 を閉じると、正面の テスト (すき間 76) がいちばん近い。単体 と 結合 は、その奥
        await begin(page, '来た道がある');
        await foldOnly(page, '実装');
        await expectArrow(page, 'ArrowRight', 'テスト', '「実装」を閉じたあとの →');
    });

    test('@editor 来た道がある: 枝を閉じて選択が外れると、来た道を忘れる', async ({ page }) => {
        await begin(page, '来た道がある');
        await foldOnly(page, '企画');
        await expect.poll(async () => (await seen(page)).selection, '「企画」を閉じたあと').toBe('none');
        await foldOnly(page);
        await expectForgotten(page);
    });
});

test.describe('編集', () => {
    // keys では何も起きず、X では図を変えずに、ノードを選ぶように知らせる
    async function expectNothingToRewrite(page: Page, before: Look, keys: readonly string[]): Promise<void> {
        const snackbar = async (): Promise<string> => (await look(page)).snackbar;
        for (const key of keys) {
            await page.keyboard.press(key);
            await expectLook(page, before, {}, key);
            expect(await snackbar(), `${key} の知らせ`).toBe('');
        }
        await page.keyboard.press('x');
        await expect.poll(snackbar, 'X の知らせ').toContain('ノードを選んでください');
        await expectLook(page, before, {}, 'X');
    }

    test('@editor 何も選んでいない: Enter と Delete では何も起きず、X では図を変えずにノードを選ぶように知らせる', async ({ page }) => {
        const before = await begin(page, '何も選んでいない');
        await expectNothingToRewrite(page, before, ['Enter', 'Delete']);
    });

    test('@editor 1 つ選んでいる: X でタスクをやめ、もう 1 度でタスクにする。名前を変える間だけメニューが消え、Delete でノードが消えて親を選ぶ', async ({ page }) => {
        const before = await begin(page, '1 つ選んでいる');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: SOURCE }, 'もう 1 度 X');

        const id = await nodeId(page, 'バック');
        await page.keyboard.press('Enter');
        await expectLook(page, before, { hasNameInput: true, hasMenu: false }, '名前の入力の間');
        await nameInput(page).fill('サーバー');
        await page.keyboard.press('Enter');
        await expectLook(page, before, { selection: 'サーバー', source: SOURCE.replace('バック', 'サーバー') }, '名前を決めたあと');
        expect(await nodeId(page, 'サーバー'), '同じノード').toBe(id);

        await begin(page, '1 つ選んでいる');
        await expectDeleted(page, ['バック'], '実装');
    });

    test('@editor 2 つ選んでいる: X は 2 つともタスクにするかやめ、Enter では何も起きず、Delete で 2 つとも消えて、初めに消したノードの親を選ぶ', async ({ page }) => {
        const before = await begin(page, '2 つ選んでいる');
        await page.keyboard.press('Enter');
        await expectLook(page, before, {}, 'Enter');
        // バック は初めからタスクなので、まず 競合の比較 もタスクになり、次に 2 つともやめる
        await page.keyboard.press('x');
        await expectLook(page, before, { source: SOURCE.replace('- 競合の比較', '- [ ] 競合の比較') }, 'X');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'もう 1 度 X');

        await begin(page, '2 つ選んでいる');
        await expectDeleted(page, ['競合の比較', 'バック'], '調査');
    });

    test('@editor グループを選んでいる: Delete では何も起きず、X では図を変えずにノードを選ぶように知らせ、Enter でグループの名前の入力が開く', async ({ page }) => {
        const before = await begin(page, 'グループを選んでいる');
        await expectNothingToRewrite(page, before, ['Delete']);
        await page.keyboard.press('Enter');
        await expect(nameInput(page)).toHaveValue('開発');
        expect(await seen(page)).toMatchObject({ selection: 'group', source: SOURCE });
    });

    test('@editor 線を選んでいる: Enter と Delete では何も起きず、X では図を変えずにノードを選ぶように知らせる', async ({ page }) => {
        const before = await begin(page, '線を選んでいる');
        await expectNothingToRewrite(page, before, ['Enter', 'Delete']);
    });

    test('@editor 図の外のノードを選んでいる: X は図の外のまま書き換え、Enter では名前の入力が見える所まで図が動き、Delete でノードが消えて親を選ぶ', async ({ page }) => {
        const before = await begin(page, '図の外のノードを選んでいる');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');
        expect((await spotOf(page, 'バック')).y, '図の外のまま').toBeGreaterThan(AREA.height);

        await begin(page, '図の外のノードを選んでいる');
        await page.keyboard.press('Enter');
        await expect(nameInput(page)).toBeVisible();
        const input = await nameInput(page).boundingBox();
        expect(input?.y, '名前の入力の上の辺').toBeGreaterThanOrEqual(0);
        expect((input?.y ?? Infinity) + (input?.height ?? 0), '名前の入力の下の辺').toBeLessThanOrEqual(AREA.height);
        expect((await seen(page)).transform, '図の位置').not.toEqual(before.transform);

        await begin(page, '図の外のノードを選んでいる');
        await expectDeleted(page, ['バック'], '実装');
    });

    test('@editor 閉じた枝のノードを選んでいる: X も名前の変更も枝を閉じたまま行い、Delete で中のノードごと消えて親を選ぶ', async ({ page }) => {
        const before = await begin(page, '閉じた枝のノードを選んでいる');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: SOURCE.replace('## 実装', '## [ ] 実装') }, 'X');

        await begin(page, '閉じた枝のノードを選んでいる');
        const id = await nodeId(page, '実装');
        await rename(page, '組み立て');
        await expect.poll(() => seen(page), '名前を決めたあと').toMatchObject({ selection: '組み立て', folded: ['組み立て'] });
        expect((await seen(page)).source).toContain('## 組み立て %dev');
        expect(await nodeId(page, '組み立て'), '同じノード').toBe(id);

        await begin(page, '閉じた枝のノードを選んでいる');
        await expectDeleted(page, ['実装', 'フロント', 'バック'], '企画');
    });

    test('@editor 薄くしたノードを選んでいる: X で完了のタスクをやめると薄くなくなり、選択はそのまま。Enter で名前の入力が開き、Delete で消える', async ({ page }) => {
        const back = page.locator('#a .mdag-node', { hasText: 'バック' });
        const before = await begin(page, '薄くしたノードを選んでいる');
        expect(before.source, '前提: 完了のタスク').toContain('- [x] バック');
        await expect(back, '前提: 薄い').toHaveAttribute('data-dimmed');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');
        await expect(back, '薄くない').not.toHaveAttribute('data-dimmed');

        await begin(page, '薄くしたノードを選んでいる');
        await page.keyboard.press('Enter');
        await expect(nameInput(page)).toBeVisible();

        await begin(page, '薄くしたノードを選んでいる');
        await expectDeleted(page, ['バック'], '実装');
    });

    test('@editor 動きを減らす設定: X でタスクをやめても選択はそのまま。Enter で名前の入力が開き、Delete でノードが消えて親を選ぶ', async ({ page }) => {
        const before = await begin(page, '動きを減らす設定');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');

        await begin(page, '動きを減らす設定');
        await page.keyboard.press('Enter');
        await expect(nameInput(page)).toBeVisible();

        await begin(page, '動きを減らす設定');
        await expectDeleted(page, ['バック'], '実装');
    });

    test('@editor 名前が空の項目を選んでいる: X は書き換えずに名前を付けるように知らせ、名前を決めてもメニューは隠れたまま。Delete で消えて親を選ぶ', async ({ page }) => {
        const before = await begin(page, '名前が空の項目を選んでいる');
        await page.keyboard.press('x');
        await expect.poll(async () => (await look(page)).snackbar, 'スナックバー').toContain('先に名前を付けてください');
        await expectLook(page, before, {}, 'X');

        await begin(page, '名前が空の項目を選んでいる');
        const id = await nodeId(page, '');
        await rename(page, '受け入れ');
        // 名前の入力が図の右に出るので、図は見える所まで動く
        await expect.poll(() => seen(page), '名前を決めたあと').toMatchObject({ selection: '受け入れ', hasMenu: false, source: SOURCE.replace(/- \n$/, '- 受け入れ\n') });
        expect(await nodeId(page, '受け入れ'), '同じノード').toBe(id);

        await begin(page, '名前が空の項目を選んでいる');
        await expectDeleted(page, [''], 'テスト');
    });

    // 反応がないときに X を押したあとの部品の位置。WebKit では、タスクの記号が外れると箱が低くなり、+ の位置も変わる
    async function offsetsAfterX(page: Page, still: StateName): Promise<Record<string, number>> {
        const before = await begin(page, still);
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, '反応がないときの X');
        return offsets(page);
    }

    for (const { state, still } of [
        { state: '反応の途中', still: '1 つ選んでいる' },
        { state: '辺が光っている途中', still: '動きを減らす設定' },
    ] as const) {
        test(`@editor ${state}: X、Enter、Delete のどれでも反応をすぐやめる。名前の入力は、反応がないときと同じ所に開く`, async ({ page }) => {
            const base = await offsetsAfterX(page, still);
            const { before } = await beginPushed(page, state);
            await page.keyboard.press('x');
            await expectLook(page, before, { reaction: 'none', source: BACK_WITHOUT_TASK }, 'X');
            await expectInPlace(page, base);

            await begin(page, still);
            await page.keyboard.press('Enter');
            await expect(nameInput(page)).toBeVisible();
            const place = await nameInput(page).boundingBox();
            await beginPushed(page, state);
            await page.keyboard.press('Enter');
            await expect(nameInput(page)).toBeVisible();
            expect(await nameInput(page).boundingBox(), '名前の入力の場所').toEqual(place);
            expect((await seen(page)).reaction, '名前の入力の間の反応').toBe('none');

            await beginPushed(page, state);
            await expectDeleted(page, ['バック'], '実装');
        });
    }

    test('@editor 押し続けの途中: X、Enter、Delete のどれでも反応をすぐやめる。X ではメニューは隠れたままで、名前の入力の間の続きのキーは入力のもの', async ({ page }) => {
        const base = await offsetsAfterX(page, '1 つ選んでいる');
        const { before } = await beginPushed(page, '押し続けの途中');
        await page.keyboard.press('x');
        await expectLook(page, before, { reaction: 'none', source: BACK_WITHOUT_TASK }, 'X');
        await expectInPlace(page, base);

        await beginPushed(page, '押し続けの途中');
        await page.keyboard.press('Enter');
        await expectLook(page, before, { reaction: 'none', hasNameInput: true }, '名前の入力');
        expect(await keepHolding(page), '続きのキーを図が受けたか').toBe(false);
        await expectLook(page, before, { reaction: 'none', hasNameInput: true }, '名前の入力の間の続きの ↓');
        await expect(nameInput(page)).toBeFocused();
        expect(await startedReactions(page), '続きで出た反応').toEqual([]);

        await beginPushed(page, '押し続けの途中');
        await expectDeleted(page, ['バック'], '実装');
    });

    test('@editor ドラッグの途中: X は受けず、Enter では名前の入力が開く。つかんだノードを Delete で消すとドラッグをやめる', async ({ page }) => {
        const before = await begin(page, 'ドラッグの途中');
        await page.keyboard.press('x');
        await expectLook(page, before, {}, 'X');
        await page.keyboard.press('Enter');
        await expect(nameInput(page)).toBeVisible();

        await begin(page, 'ドラッグの途中');
        await expectDeleted(page, ['バック'], '実装');
        const { source } = await seen(page);
        await page.mouse.up();
        await frames(page);
        expect((await seen(page)).source, '離したあと').toBe(source);
    });

    for (const state of ['配置の動きの途中', '反応を待っている'] as const) {
        test(`@editor ${state}: X は書き換えて描き直し、Enter では名前の入力が開き、Delete でノードが消える。反応は出ない`, async ({ page }) => {
            const before = await begin(page, state);
            await page.keyboard.press('x');
            await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');
            await expectNoReactionAfterMoving(page);

            await begin(page, state);
            await page.keyboard.press('Enter');
            await expect(nameInput(page)).toBeVisible();
            await expectNoReactionAfterMoving(page);

            await begin(page, state);
            await expectDeleted(page, ['バック'], '実装');
            await expectNoReactionAfterMoving(page);
        });
    }

    test('@editor メニューを隠している: 同じノードのままの X と名前の変更では隠したままで、Delete で親が選ばれると出る', async ({ page }) => {
        const before = await begin(page, 'メニューを隠している');
        await page.keyboard.press('x');
        await expectLook(page, before, { source: BACK_WITHOUT_TASK }, 'X');

        await begin(page, 'メニューを隠している');
        await rename(page, 'サーバー');
        await expectLook(page, before, { selection: 'サーバー', source: SOURCE.replace('バック', 'サーバー') }, '名前を決めたあと');

        await begin(page, 'メニューを隠している');
        await expectDeleted(page, ['バック'], '実装');
        expect(await seen(page), '親を選んだあと').toMatchObject({ hasMenu: true });
    });

    test('@editor 来た道がある: 同じノードのままの X と名前の変更では忘れず、Delete で別のノードが選ばれると忘れる', async ({ page }) => {
        await begin(page, '来た道がある');
        await page.keyboard.press('x');
        await expect.poll(async () => (await seen(page)).source).toContain('## [ ] 実装');
        await expectArrow(page, 'ArrowRight', 'バック', 'X のあとの →');

        await begin(page, '来た道がある');
        await rename(page, '組み立て');
        await expect.poll(async () => (await seen(page)).selection).toBe('組み立て');
        await expectArrow(page, 'ArrowRight', 'バック', '名前を変えたあとの →');

        // 消したあとに元に戻すと、同じ 実装 が選ばれる。来た道が残っていれば バック へ戻ってしまう
        await begin(page, '来た道がある');
        await expectDeleted(page, ['実装', 'フロント', 'バック'], '企画');
        await undo(page);
        await expect.poll(async () => (await seen(page)).selection, '元に戻したあと').toBe('実装');
        await expectArrow(page, 'ArrowRight', 'フロント', '来た道を忘れたあとの →');
    });
});

test.describe('ドキュメント', () => {
    // 状態を起こす前に 聞き取り を選んで X を押しておくので、⌘Z で、Markdown は初めのものに、選択は 聞き取り に戻る
    const EDITED: Options = { before: turnTask('聞き取り') };
    const RESTORED = { selection: '聞き取り', source: SOURCE };

    for (const { state, stays } of [
        { state: '何も選んでいない', stays: '何も選んでいないまま' },
        { state: '1 つ選んでいる', stays: '選んだまま' },
        { state: '2 つ選んでいる', stays: '2 つとも選んだまま' },
        { state: 'グループを選んでいる', stays: '選んだまま' },
        { state: '線を選んでいる', stays: '選んだまま' },
        { state: '図の外のノードを選んでいる', stays: '図の外のまま選んでいる' },
        { state: '閉じた枝のノードを選んでいる', stays: '枝は閉じたままで選んだまま' },
        { state: '名前が空の項目を選んでいる', stays: '選んだままでメニューは隠れたまま' },
        { state: '動きを減らす設定', stays: '選んだまま' },
    ] as const) {
        test(`@editor ${state}: ⌘Z で Markdown と前の選択に戻る。外から差し替えると描き直し、${stays}`, async ({ page }) => {
            const { folded } = await begin(page, state, EDITED);
            await undo(page);
            await expect.poll(() => seen(page), '⌘Z').toMatchObject({ ...RESTORED, folded });

            const before = await begin(page, state);
            const selection = await selectionOf(page);
            await replace(page);
            await expectLook(page, before, { source: REPLACED }, '差し替えたあと');
            expect(await selectionOf(page), '番号と名前').toEqual(selection);
            if (state === '図の外のノードを選んでいる') expect((await spotOf(page, 'バック')).y, '図の外のまま').toBeGreaterThan(AREA.height);
        });
    }

    test('@editor 薄くしたノードを選んでいる: ⌘Z を押すたびに Markdown と、その書き換えの前の選択に戻る。外から差し替えても選んだまま', async ({ page }) => {
        await begin(page, '薄くしたノードを選んでいる', EDITED);
        await undo(page);
        await expect.poll(() => seen(page), '完了にする前').toMatchObject({ selection: 'バック', source: SOURCE.replace('- 聞き取り', '- [ ] 聞き取り') });
        await undo(page);
        await expect.poll(() => seen(page), 'もう 1 つ前').toMatchObject(RESTORED);

        const before = await begin(page, '薄くしたノードを選んでいる');
        await replace(page);
        await expectLook(page, before, { source: REPLACED }, '差し替えたあと');
    });

    for (const state of ['反応の途中', '押し続けの途中', '辺が光っている途中'] as const) {
        test(`@editor ${state}: ⌘Z でも外からの差し替えでも、反応をすぐやめて元の位置に描き直す`, async ({ page }) => {
            const edited = await beginPushed(page, state, EDITED);
            await undo(page);
            await expect.poll(() => seen(page), '⌘Z').toMatchObject({ ...RESTORED, reaction: 'none' });
            // + などは、選び直した 聞き取り のものになる
            await expectInPlace(page, edited.base, ['箱', '下線']);

            const { before, base } = await beginPushed(page, state);
            await replace(page);
            await expectLook(page, before, { reaction: 'none', source: REPLACED }, '差し替えたあと');
            await expectInPlace(page, base);
        });
    }

    test('@editor ドラッグの途中: ⌘Z でも外からの差し替えでもドラッグをやめ、離しても何も移さない', async ({ page }) => {
        for (const { name, options, change, source } of [
            { name: '⌘Z', options: EDITED, change: undo, source: SOURCE },
            { name: '差し替え', options: {}, change: replace, source: REPLACED },
        ]) {
            await begin(page, 'ドラッグの途中', options);
            await change(page);
            await expect.poll(() => seen(page), name).toMatchObject({ isDragging: false, source });
            const { x, y } = await spotOf(page, 'テスト');
            await page.mouse.move(x, y, { steps: 3 });
            await page.mouse.up();
            await frames(page);
            expect(await seen(page), `${name}のあとに離したあと`).toMatchObject({ isDragging: false, source });
        }
    });

    for (const state of ['配置の動きの途中', '反応を待っている'] as const) {
        test(`@editor ${state}: ⌘Z で Markdown と前の選択に戻る。外から差し替えると描き直し、選んだまま。反応は出ない`, async ({ page }) => {
            await begin(page, state, EDITED);
            await undo(page);
            await expect.poll(() => seen(page), '⌘Z').toMatchObject(RESTORED);
            await expectNoReactionAfterMoving(page);

            const before = await begin(page, state);
            await replace(page);
            await expectLook(page, before, { source: REPLACED }, '差し替えたあと');
            await expectNoReactionAfterMoving(page);
        });
    }

    test('@editor メニューを隠している: ⌘Z で別のノードが選ばれると出て、同じノードのままなら隠したまま。外からの差し替えでも隠したまま', async ({ page }) => {
        await begin(page, 'メニューを隠している', EDITED);
        await undo(page);
        await expect.poll(() => seen(page), '別のノードに戻ったあと').toMatchObject({ ...RESTORED, hasMenu: true });

        const same = await begin(page, 'メニューを隠している', { before: turnTask('バック') });
        await undo(page);
        await expectLook(page, same, { source: SOURCE }, '同じノードのまま戻ったあと');

        const before = await begin(page, 'メニューを隠している');
        await replace(page);
        await expectLook(page, before, { source: REPLACED }, '差し替えたあと');
    });

    test('@editor 来た道がある: ⌘Z で別のノードが選ばれると忘れ、同じノードのままなら忘れない', async ({ page }) => {
        // やり直すと、同じ 実装 が選ばれる。来た道が残っていれば バック へ戻ってしまう
        await begin(page, '来た道がある', EDITED);
        await undo(page);
        await expect.poll(async () => (await seen(page)).selection, '⌘Z').toBe('聞き取り');
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect.poll(async () => (await seen(page)).selection, 'やり直したあと').toBe('実装');
        await expectArrow(page, 'ArrowRight', 'フロント', '別のノードに戻ったあとの →');

        await begin(page, '来た道がある', { before: turnTask('実装') });
        await undo(page);
        await expect.poll(() => seen(page), '⌘Z').toMatchObject({ selection: '実装', source: SOURCE });
        await expectArrow(page, 'ArrowRight', 'バック', '同じノードのままの →');
    });

    test('@editor 来た道がある: 外から差し替えても忘れず、来たノードの名前が変わっていれば忘れる', async ({ page }) => {
        await begin(page, '来た道がある');
        await replace(page);
        await expectArrow(page, 'ArrowRight', 'バック', '名前が同じときの →');

        await begin(page, '来た道がある');
        await page.evaluate((source) => void (window as unknown as StateWindow).editor?.setSource(source), SOURCE.replace('バック', 'サーバー'));
        await expect.poll(() => labels(page)).toContain('サーバー');
        await expectArrow(page, 'ArrowRight', 'フロント', '名前が変わったときの →');
    });
});

test.describe('モードと検索と片付け', () => {
    for (const { state, view, search } of [
        { state: '何も選んでいない', view: '閲覧になり', search: '検索を開いても選ばない' },
        { state: '1 つ選んでいる', view: '閲覧にすると選択とメニューが消え', search: '検索を開いても選択とメニューはそのまま' },
        { state: '2 つ選んでいる', view: '閲覧にすると選択が全部外れ', search: '検索を開いても選択はそのまま' },
        { state: 'グループを選んでいる', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
        { state: '線を選んでいる', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
        { state: '図の外のノードを選んでいる', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
        { state: '閉じた枝のノードを選んでいる', view: '閲覧にすると選択だけが外れて枝は閉じたまま', search: '検索を開いても選択はそのまま' },
        { state: '薄くしたノードを選んでいる', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
        { state: '名前が空の項目を選んでいる', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
        { state: '動きを減らす設定', view: '閲覧にすると選択が外れ', search: '検索を開いても選択はそのまま' },
    ] as const) {
        test(`@editor ${state}: ${view}、${search}。片付けると何も残らない`, async ({ page }) => {
            await expectViewMode(page, await begin(page, state, SWITCHABLE));
            await expectSearch(page, await begin(page, state));
            await begin(page, state);
            await expectDestroyed(page);
        });
    }

    test('@editor メニューを隠している: 検索を開いても隠したままで、閲覧から戻して選び直すと出る。片付けると何も残らない', async ({ page }) => {
        await expectViewMode(page, await begin(page, 'メニューを隠している', SWITCHABLE));
        await clickNode(page, 'バック');
        await expect.poll(() => seen(page), '選び直したあと').toMatchObject({ selection: 'バック', hasMenu: true });

        await expectSearch(page, await begin(page, 'メニューを隠している'));
        await begin(page, 'メニューを隠している');
        await expectDestroyed(page);
    });

    test('@editor 来た道がある: 閲覧にすると忘れ、検索を開いても忘れない。片付けると何も残らない', async ({ page }) => {
        await expectViewMode(page, await begin(page, '来た道がある', SWITCHABLE));
        await expectForgotten(page);

        await expectSearch(page, await begin(page, '来た道がある'));
        await page.keyboard.press('Escape');
        await expect.poll(() => seen(page), '検索を閉じたあと').toMatchObject({ hasSearch: false, selection: '実装' });
        await expectArrow(page, 'ArrowRight', 'バック', '検索を閉じたあとの →');

        await begin(page, '来た道がある');
        await expectDestroyed(page);
    });

    for (const state of ['反応の途中', '辺が光っている途中'] as const) {
        test(`@editor ${state}: 閲覧にしても検索を開いても図を片付けても、反応はすぐ消える`, async ({ page }) => {
            const viewed = await beginPushed(page, state, SWITCHABLE);
            await expectViewMode(page, viewed.before);
            await expectInPlace(page, viewed.base, ['箱', '下線']);

            const { before, base } = await beginPushed(page, state);
            await expectSearch(page, before);
            await expectInPlace(page, base);

            await beginPushed(page, state);
            await expectDestroyed(page);
        });
    }

    test('@editor 押し続けの途中: 閲覧、検索、片付けのどれでも反応をすぐやめ、続きのキーを図は受けない', async ({ page }) => {
        const viewed = await beginPushed(page, '押し続けの途中', SWITCHABLE);
        expect(await setMode(page, 'view'), '閲覧に切り替える').toBe(true);
        const reading = { ...viewed.before, mode: 'view', selection: 'none', hasMenu: false, reaction: 'none' } as const;
        await expectLook(page, reading, {}, '閲覧');
        await expectInPlace(page, viewed.base, ['箱', '下線']);
        expect(await keepHolding(page), '閲覧で図が続きのキーを受けたか').toBe(false);
        await expectLook(page, reading, {}, '閲覧の続きの ↓');

        const { before } = await beginPushed(page, '押し続けの途中');
        await expectSearch(page, before);
        await keepHolding(page);
        await expectLook(page, before, { reaction: 'none', hasSearch: true }, '検索の入力欄での続きの ↓');
        expect(await isSearchFocused(page), '続きのあとのフォーカス').toBe(true);

        await beginPushed(page, '押し続けの途中');
        await expectDestroyed(page);
        expect(await keepHolding(page), '片付けた図が続きのキーを受けたか').toBe(false);
        await expect(page.locator('#a [class^="mdag-"]'), '続きのあとに残った要素').toHaveCount(0);
        expect(await startedReactions(page), '出た反応').toEqual([]);
    });

    test('@editor ドラッグの途中: 閲覧にするとドラッグをやめて選択が外れ、検索バーは開かない。片付けるとドラッグも図も消える', async ({ page }) => {
        await expectViewMode(page, await begin(page, 'ドラッグの途中', SWITCHABLE));

        const before = await begin(page, 'ドラッグの途中');
        await page.keyboard.press('ControlOrMeta+f');
        await expectLook(page, before, {}, '⌘F');

        await begin(page, 'ドラッグの途中');
        await expectDestroyed(page);
        await page.mouse.up();
        await expect(page.locator('#a [class^="mdag-"]'), '離したあとに残った要素').toHaveCount(0);
    });

    for (const state of ['配置の動きの途中', '反応を待っている'] as const) {
        test(`@editor ${state}: 閲覧にすると選択が外れ、検索を開いても選択はそのままで、片付けると図が消える。反応は出ない`, async ({ page }) => {
            await expectViewMode(page, await begin(page, state, SWITCHABLE));
            await expectNoReactionAfterMoving(page);

            await expectSearch(page, await begin(page, state));
            await expectNoReactionAfterMoving(page);

            await begin(page, state);
            await expectDestroyed(page);
            await page.clock.runFor(2000);
            expect(await startedReactions(page), '出た反応').toEqual([]);
        });
    }
});

test.describe('時間がたつ', () => {
    // 10 秒たっても変わらない
    async function expectNothingChanges(page: Page, before: Look): Promise<void> {
        await page.clock.runFor(10_000);
        await expectLook(page, before, {}, '10 秒あと');
        expect(await startedReactions(page), '出た反応').toEqual([]);
    }

    for (const state of [
        '何も選んでいない',
        '1 つ選んでいる',
        '2 つ選んでいる',
        'グループを選んでいる',
        '線を選んでいる',
        '図の外のノードを選んでいる',
        '閉じた枝のノードを選んでいる',
        '薄くしたノードを選んでいる',
        '動きを減らす設定',
        'ドラッグの途中',
    ] as const) {
        test(`@editor ${state}: 時間がたっても何も変わらない`, async ({ page }) => {
            await page.clock.install();
            await expectNothingChanges(page, await begin(page, state));
        });
    }

    for (const state of ['名前が空の項目を選んでいる', 'メニューを隠している'] as const) {
        test(`@editor ${state}: 時間がたっても、メニューは隠れたまま`, async ({ page }) => {
            await page.clock.install();
            await expectNothingChanges(page, await begin(page, state));
        });
    }

    test('@editor 来た道がある: 時間がたっても忘れない', async ({ page }) => {
        await page.clock.install();
        await expectNothingChanges(page, await begin(page, '来た道がある'));
        await expectArrow(page, 'ArrowRight', 'バック', '時間がたったあとの →');
    });

    for (const { state, end } of [
        { state: '反応の途中', end: 'どの部品も元の位置に戻る' },
        { state: '辺が光っている途中', end: '光る線の要素も残らない' },
    ] as const) {
        test(`@editor ${state}: 反応は時間がたつと終わり、${end}`, async ({ page }) => {
            const { before, base } = await beginPushed(page, state);
            await releaseReactions(page);
            await expectLook(page, before, { reaction: 'none' }, '反応が終わったあと');
            await expectInPlace(page, base);
            await expect(page.locator('#a .mdag-edge-light'), '光る線の要素').toHaveCount(0);
        });
    }

    test('@editor 押し続けの途中: 反応は時間がたつと終わり、押し続けていても、また出ることはない', async ({ page }) => {
        const { before, base } = await beginPushed(page, '押し続けの途中');
        await releaseReactions(page);
        await expectLook(page, before, { reaction: 'none' }, '反応が終わったあと');
        await expectInPlace(page, base);
        for (let count = 0; count < 5; count += 1) await keepHolding(page);
        await expectLook(page, before, { reaction: 'none' }, '押し続けの続き');
        expect(await startedReactions(page), '続きで出た反応').toEqual([]);
    });

    test('@editor 配置の動きの途中: 時間がたつと動きが終わり、反応は出ない', async ({ page }) => {
        const before = await begin(page, '配置の動きの途中');
        expect(await isSettled(page), '前提: 動いている').toBe(false);
        await expectNoReactionAfterMoving(page);
        await expectLook(page, before, {}, '動きが終わったあと');
    });

    test('@editor 反応を待っている: 配置の動きが終わってから、反応を 1 回だけ出す', async ({ page }) => {
        const before = await begin(page, '反応を待っている');
        await page.clock.runFor(100);
        expect(await isSettled(page), '前提: まだ動いている').toBe(false);
        expect(await startedReactions(page), '動いている間に出た反応').toEqual([]);
        await page.clock.runFor(1000);
        expect(await isSettled(page), '動きが終わったか').toBe(true);
        expect(await startedReactions(page), '動きが終わってから出た反応').toEqual(['バック']);
        await expectLook(page, before, { reaction: 'none' }, '反応が終わったあと');
        await page.clock.runFor(2000);
        expect(await startedReactions(page), 'そのあとに出た反応').toEqual(['バック']);
    });
});
