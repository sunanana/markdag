// GUI 編集の矢印キーとマウス: 図の状態ごとに起きることと、矢印キーを押す場所ごとに起きること。状態を起こす部品は、同じ場所の共通の部品にある。
// ビルドした配布物の図で、キーとマウスを使って見る。先に npm run build。
// 6px の動きと光る辺の量と長さ、近さの式の細かい所、ドラッグを離す相手は、それぞれのテストが見ているので、ここでは起きたことと、変わらないものを見る。
// 行き先の期待は要件の式から手で計算した。左から右の図の箱 (画面の px。図は 2 倍で描かれるので、式の px はこの半分):
//   企画 x 183..247 y 443..483
//   調査 x 383..447 y 301..341、聞き取り x 583..711 y 230..270、競合の比較 x 583..743 y 283..323
//   設計 x 583..647 y 372..412、画面 x 783..847 y 346..386、API x 783..836 y 398..438
//   実装 x 383..518 y 531..571、フロント x 655..897 y 505..545、バック x 655..865 y 558..598
//   テスト x 1049..1143 y 523..563、単体 x 1279..1343 y 491..531、結合 x 1279..1343 y 543..583、名前が空の項目 x 1279 y 628
import { expect, test, type Page } from '@playwright/test';
import {
    AREA,
    BLANK,
    STATES,
    clickNode,
    documentOf,
    enter,
    evaluateEditor,
    foldOnly,
    look,
    mountFigure,
    nodeId,
    spotOf,
    startedReactions,
    type ArrowKey,
    type Look,
    type State,
    type StateName,
    type StateWindow,
} from './arrow-states';

// 前から変わるものだけを書く。書かないものは、前と同じことを確かめる
type Change = { [Key in keyof Look]?: unknown };
type Spot = { x: number; y: number };
type Places = Record<string, [x: number, y: number, width: number, height: number]>;

// バック から ↑ で動いたとき
const MOVED: Change = { selection: 'フロント', hasMenu: false, reaction: 'none' };
// バック から ↑ を押し続けた道筋。フロント 6、API 33、画面 6、競合の比較 はすき間 11、左へ 20 で (11 + 40) × 1.5 = 77、聞き取り 6。その上には何もない
const UPWARD = ['フロント', 'API', '画面', '競合の比較', '聞き取り', '聞き取り', '聞き取り'];

let errors: string[] = [];

test.beforeEach(({ page }) => {
    errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
});
test.afterEach(() => {
    expect(errors, 'ページのエラー').toEqual([]);
});

// 2 コマ待つ。配置の動きの途中の状態では、止めてある時計を進める
async function frames(page: Page, isClockStopped = false): Promise<void> {
    if (isClockStopped) await page.clock.runFor(34);
    else await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function expectLook(page: Page, before: Look, change: Change, message: string, isClockStopped = false): Promise<void> {
    await frames(page, isClockStopped);
    await expect.poll(() => look(page), message).toEqual({ ...before, ...change });
}

const selectionOf = async (page: Page): Promise<string> => (await look(page)).selection;

// 新しく始まる反応を留める
const holdReactions = (page: Page): Promise<void> => page.evaluate(() => void ((window as unknown as StateWindow).isHeld = true));

// 留めている反応を、いちばん遠い所 (0.084 秒) まで進める
async function toFarthest(page: Page): Promise<void> {
    // 選んだ次のコマで部品が置き直されると、始まる前の動きは初めからになる
    await frames(page);
    await page.evaluate(() => {
        for (const animation of (window as unknown as StateWindow).reactions()) animation.currentTime = 84;
    });
}

// 留めている反応をいつもの速さで進め、途中でやめずに終わりまで動いたかを返す
const runToEnd = (page: Page): Promise<boolean> =>
    page.evaluate(async () => {
        const target = window as unknown as StateWindow;
        target.isHeld = false;
        const running = target.reactions();
        for (const animation of running) animation.playbackRate = 1;
        const ends = await Promise.allSettled(running.map((animation) => animation.finished));
        return running.length > 0 && ends.every(({ status }) => status === 'fulfilled');
    });

const NODE_PARTS = { 箱: '.mdag-box', 下線: '.mdag-underline', 丸: '.mdag-fold' };
const ALL_PARTS = { ...NODE_PARTS, '+ と点': '[data-handle]', チェック: '.mdag-editor-task-check', メニュー: '.mdag-editor-bar', 外枠: '.mdag-editor-selection-bounds', 線: '.mdag-edges path', 枠: '.mdag-frames > *' };

// 画面に出ている部品の矩形 (画面の px)。ノードの部品は「箱 バック」のように、名前を付けて引く
const places = (page: Page, parts: Record<string, string> = NODE_PARTS): Promise<Places> =>
    page.evaluate((parts) => {
        const nodes = (window as unknown as StateWindow).editor?.view.getDocument()?.parsed.nodes ?? [];
        const found: Record<string, [number, number, number, number]> = {};
        for (const [part, selector] of Object.entries(parts)) {
            for (const element of document.querySelectorAll(`#a :is(${selector})`)) {
                if (!element.checkVisibility()) continue;
                const owner = element.closest('[data-id]')?.getAttribute('data-id');
                const label = nodes.find((node) => String(node.id) === owner)?.refText;
                const name = label === undefined ? part : `${part} ${label}`;
                let key = name;
                for (let count = 2; key in found; count += 1) key = `${name} ${count}`;
                const { x, y, width, height } = element.getBoundingClientRect();
                found[key] = [x, y, width, height];
            }
        }
        return found;
    }, parts);

// 前から真ん中が動いた部品と、動いた量 (0.1px より小さい差は数えない)。増えたか消えたものは「変わった」。
// 大きさは比べない (マウスカーソルを乗せたノードにつながる線は太くなり、firefox は線の太さも矩形に入れる)
function moves(before: Places, after: Places): Record<string, [number, number] | '変わった'> {
    const result: Record<string, [number, number] | '変わった'> = {};
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const [from, to] = [before[name], after[name]];
        if (!from || !to) {
            result[name] = '変わった';
            continue;
        }
        const [dx, dy] = [to[0] - from[0] + (to[2] - from[2]) / 2, to[1] - from[1] + (to[3] - from[3]) / 2];
        if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) result[name] = [Math.round(dx * 10) / 10 + 0, Math.round(dy * 10) / 10 + 0];
    }
    return result;
}

// key を押したまま keydown を times 回届け、そのたびに見えているものを返す。キーは離さない
async function holding(page: Page, key: ArrowKey, times: number): Promise<Look[]> {
    const looks: Look[] = [];
    for (let count = 0; count < times; count += 1) {
        await page.keyboard.down(key);
        looks.push(await look(page));
    }
    return looks;
}
const pathOf = (looks: Look[]): string[] => looks.map(({ selection }) => selection);

// マウスカーソルを動かさずに押して離す (click は動きの知らせも出す)
async function pressHere(page: Page): Promise<void> {
    await page.mouse.down();
    await page.mouse.up();
}

async function dragFrom(page: Page, { x, y }: Spot): Promise<void> {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y + 60, { steps: 3 });
}

const boxOf = async (page: Page, label: string): Promise<{ x: number; y: number; width: number; height: number }> => {
    const box = await page.locator(`#a .mdag-node[data-id="${await nodeId(page, label)}"] .mdag-box`).boundingBox();
    if (!box) throw new Error(`「${label}」の箱がない`);
    return box;
};

const isInside = async (page: Page, label: string): Promise<boolean> => {
    const { x, y, width, height } = await boxOf(page, label);
    return x >= 0 && y >= 0 && x + width <= AREA.width && y + height <= AREA.height;
};

// メニューが、そのノードのすぐ上か下に出ている
async function expectMenuAt(page: Page, label: string): Promise<void> {
    await expect
        .poll(async () => {
            const [menu, box] = [await page.locator('#a .mdag-editor-bar').boundingBox(), await boxOf(page, label)];
            if (!menu) return false;
            const gap = Math.max(box.y - menu.y - menu.height, menu.y - box.y - box.height);
            return menu.x < box.x + box.width && box.x < menu.x + menu.width && gap >= 0 && gap < 60;
        }, `メニューが「${label}」のそばに出ている`)
        .toBe(true);
}

test.describe('矢印キー', () => {
    interface KeyRow {
        state: StateName;
        what: string;
        has: { key: ArrowKey; change: Change };
        // reacts は、反応が 1 回出るノードの名前
        none: { key: ArrowKey; change: Change; reacts: string };
    }
    const UP = { key: 'ArrowUp', change: MOVED } as const;
    const DOWN = { key: 'ArrowDown', change: { reaction: 'moving' }, reacts: 'バック' } as const;
    const DOWN_LIGHT = { key: 'ArrowDown', change: { reaction: 'light' }, reacts: 'バック' } as const;
    const KEY_ROWS: KeyRow[] = [
        { state: '1 つ選んでいる', what: '行き先があれば動いてメニューを隠し、なければメニューを出したまま反応を出す', has: UP, none: DOWN },
        { state: '2 つ選んでいる', what: '最後に選んだノードから動いて 1 つの選択になり、行き先がなければ 2 つとも選んだまま反応を出す', has: UP, none: DOWN },
        {
            state: '閉じた枝のノードを選んでいる',
            what: '子へ進むキーでも枝を閉じたまま、見えているノードへ動き、行き先がなければ反応を出す',
            // テスト は線の先で正面の 76。設計 はすき間 32、上へ 45 で (32 + 90) × 1.5 = 183
            has: { key: 'ArrowRight', change: { selection: 'テスト', hasMenu: false } },
            none: { key: 'ArrowDown', change: { reaction: 'moving' }, reacts: '実装' },
        },
        {
            state: '閉じた枝のノードを選んでいて、子の側に何もない',
            what: '子へ進むキーを押しても枝を開かずに反応を出し、親の側へは枝を閉じたまま動く',
            has: { key: 'ArrowLeft', change: { selection: '実装', hasMenu: false } },
            none: { key: 'ArrowRight', change: { reaction: 'moving' }, reacts: 'テスト' },
        },
        { state: '薄くしたノードを選んでいる', what: '薄くしたノードへも動き、行き先がなければ反応を出す', has: UP, none: DOWN },
        {
            state: '名前が空の項目を選んでいる',
            what: '大きさのない箱として測って動き、行き先がなければ選択を変えずに反応を出す',
            has: { key: 'ArrowUp', change: { selection: '結合' } },
            none: { key: 'ArrowDown', change: { reaction: 'moving' }, reacts: '' },
        },
        { state: '反応の途中', what: '行き先があれば反応を止めてすぐ動き、なければ反応を出し直す', has: UP, none: DOWN },
        { state: 'メニューを隠している', what: 'メニューを隠したまま、動くか反応を出す', has: UP, none: DOWN },
        { state: '動きを減らす設定', what: '行き先があればふつうに動き、なければ押した側の辺が光る', has: UP, none: DOWN_LIGHT },
        { state: '辺が光っている途中', what: '行き先があれば光を消して動き、なければ光り直す', has: UP, none: DOWN_LIGHT },
    ];
    for (const { state, what, has, none } of KEY_ROWS) {
        test(`@editor ${state}: ${what}。Shift つきでも同じ`, async ({ page }) => {
            for (const shift of ['', 'Shift+']) {
                await enter(page, state);
                await holdReactions(page);
                const before = await look(page);
                await page.keyboard.press(`${shift}${has.key}`);
                await expectLook(page, before, has.change, `${shift}${has.key}`);
                expect(await startedReactions(page), `${shift}${has.key} では反応を出さない`).toEqual([]);

                await enter(page, state);
                await holdReactions(page);
                await page.keyboard.press(`${shift}${none.key}`);
                await expectLook(page, before, none.change, `${shift}${none.key}`);
                expect(await startedReactions(page), `${shift}${none.key} の反応は 1 回`).toEqual([none.reacts]);
            }
        });
    }

    const ANY_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowDown'];

    test('@editor 何も選んでいない: どの向きのキーでも、マウスカーソルにいちばん近いノードを選び、メニューは出さない。カーソルがウィンドウの外ならルート', async ({ page }) => {
        await enter(page, '何も選んでいない');
        const before = await look(page);
        for (const key of ANY_KEYS) {
            await page.keyboard.press(key);
            await expectLook(page, before, { selection: 'バック' }, key);
            await page.keyboard.press('Escape');
            await expectLook(page, before, {}, `${key} のあとの Esc`);
        }
        await page.mouse.move(-5, 300);
        await page.keyboard.press('ArrowUp');
        await expectLook(page, before, { selection: '企画' }, 'カーソルがウィンドウの外');
        expect(await startedReactions(page)).toEqual([]);
    });

    for (const [state, nearest] of [
        ['グループを選んでいる', '実装'],
        ['線を選んでいる', '設計'],
    ] as const) {
        test(`@editor ${state}: どの向きのキーでも、マウスカーソルにいちばん近いノードを選び、メニューは隠れる。Shift つきでも同じ`, async ({ page }) => {
            for (const key of ANY_KEYS) {
                await enter(page, state);
                const before = await look(page);
                await page.keyboard.press(key);
                await expectLook(page, before, { selection: nearest, hasMenu: false }, key);
                expect(await startedReactions(page), key).toEqual([]);
            }
        });
    }

    // 実装 の下にあるのは、右へ 380 離れた名前が空の項目だけなので、行き先はない
    test('@editor 1 つ選んでいる: 行き先がなければ、ノードと丸と付いている部品だけが動き、メニューもほかのノードも動かず、ページもスクロールしない', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await clickNode(page, '実装');
        await holdReactions(page);
        await frames(page);
        const [before, rest] = [await look(page), await places(page, ALL_PARTS)];
        expect(Object.keys(rest), '前提: 動かないものも出ている').toEqual(expect.arrayContaining(['メニュー', '線', '枠']));
        await page.keyboard.press('ArrowDown');
        await toFarthest(page);
        const moved = moves(rest, await places(page, ALL_PARTS));
        expect(moved).toMatchObject({ '箱 実装': [0, 6], '丸 実装': [0, 6] });
        expect(Object.keys(moved).filter((name) => !/実装|^\+ と点|^チェック/.test(name)), 'ほかに動いたもの').toEqual([]);
        await expectLook(page, before, { reaction: 'moving' }, '反応の途中');
        await expect.poll(() => page.evaluate(() => (window as unknown as StateWindow).isDefaultPrevented), 'ブラウザの既定の動きを止めた').toBe(true);
        expect(await runToEnd(page)).toBe(true);
        expect(moves(rest, await places(page, ALL_PARTS)), '終わったあと').toEqual({});
    });

    test('@editor 2 つ選んでいる: 行き先がなければ、最後に選んだノードだけが動き、まわりの枠は動かない', async ({ page }) => {
        await enter(page, '2 つ選んでいる');
        await holdReactions(page);
        await frames(page);
        const rest = await places(page, ALL_PARTS);
        expect(Object.keys(rest), '前提: まわりの枠が出ている').toContain('外枠');
        await page.keyboard.press('ArrowDown');
        await toFarthest(page);
        const moved = moves(rest, await places(page, ALL_PARTS));
        expect(moved).toMatchObject({ '箱 バック': [0, 6] });
        expect(Object.keys(moved).filter((name) => !name.includes('バック')), 'ほかに動いたもの').toEqual([]);
    });

    test('@editor 名前が空の項目を選んでいる: 行き先がなければ、大きさのない箱と、付いている部品が動く', async ({ page }) => {
        await enter(page, '名前が空の項目を選んでいる');
        await holdReactions(page);
        await frames(page);
        const rest = await places(page, ALL_PARTS);
        // 大きさのない箱は、見えている部品には数えられない
        const id = await nodeId(page, '');
        const emptyBox = (): Promise<number[]> =>
            page.evaluate((id) => {
                const box = document.querySelector(`#a .mdag-node[data-id="${id}"] .mdag-box`)?.getBoundingClientRect();
                return box ? [box.y, box.width, box.height] : [];
            }, id);
        const [top = NaN] = await emptyBox();
        await page.keyboard.press('ArrowDown');
        await toFarthest(page);
        const [after = NaN, ...size] = await emptyBox();
        expect(after - top).toBeCloseTo(6, 1);
        expect(size, '幅と高さ').toEqual([0, 0]);
        const moved = moves(rest, await places(page, ALL_PARTS));
        const attached = Object.keys(rest).filter((name) => /^\+ と点|^チェック/.test(name));
        expect(attached.length, '前提: 付いている部品が出ている').toBeGreaterThan(0);
        for (const name of attached) expect(moved[name], name).toEqual([0, 6]);
        expect(Object.keys(moved).filter((name) => !attached.includes(name) && !/^(箱|下線) $/.test(name)), 'ほかに動いたもの').toEqual([]);
        expect(await look(page)).toMatchObject({ selection: '(空)', reaction: 'moving' });
    });

    test('@editor 図の外のノードを選んでいる: 図の外のノードへも動いて、見える所まで図が動き、行き先がなければ図は動かさず反応だけを出す。Shift つきでも同じ', async ({ page }) => {
        for (const shift of ['', 'Shift+']) {
            await enter(page, '図の外のノードを選んでいる');
            await holdReactions(page);
            // 行き先の フロント も図の外へ出す
            await evaluateEditor(page, ({ view }) => view.panBy(0, 200));
            for (const label of ['バック', 'フロント']) expect(await isInside(page, label), `前提: 「${label}」は図の外`).toBe(false);
            const before = await look(page);
            await page.keyboard.press(`${shift}ArrowDown`);
            await expectLook(page, before, { reaction: 'moving' }, `${shift}ArrowDown`);
            expect(await startedReactions(page), `${shift}ArrowDown の反応は 1 回`).toEqual(['バック']);

            await page.keyboard.press(`${shift}ArrowUp`);
            await expect.poll(() => isInside(page, 'フロント'), `${shift}ArrowUp で動いた先が見える`).toBe(true);
            const after = await look(page);
            expect(after).toEqual({ ...before, selection: 'フロント', hasMenu: false, transform: { x: expect.any(Number), y: expect.any(Number), k: before.transform.k } });
            expect(after.transform, '図が動いた').not.toEqual(before.transform);
        }
    });

    interface HoldRow {
        state: StateName;
        what: string;
        key: ArrowKey;
        path: string[];
        // 押し続けている間に出た反応 (出たノードの名前)
        reacts: string[];
    }
    const HOLD_ROWS: HoldRow[] = [
        { state: '何も選んでいない', what: '1 回目でカーソルに近いノードを選び、続きはそこから動いて、端で 1 回反応を出す', key: 'ArrowUp', path: ['バック', ...UPWARD], reacts: ['聞き取り'] },
        { state: '1 つ選んでいる', what: '行き先がある間は動き続け、端で 1 回だけ反応を出す', key: 'ArrowUp', path: UPWARD, reacts: ['聞き取り'] },
        { state: '2 つ選んでいる', what: '最後に選んだノードから動き続ける', key: 'ArrowUp', path: UPWARD, reacts: ['聞き取り'] },
        { state: '2 つ選んでいる', what: '端に着いていれば、2 つとも選んだまま 1 回だけ反応を出す', key: 'ArrowDown', path: ['競合の比較+バック', '競合の比較+バック', '競合の比較+バック'], reacts: ['バック'] },
        // 実装 ↑: 調査 は正面で 95。設計 は (60 + 65) × 1.5 = 186。調査 ↑: 聞き取り だけが残る
        { state: 'グループを選んでいる', what: '1 回目でカーソルに近いノードを選び、続きはそこから動いて、端で 1 回反応を出す', key: 'ArrowUp', path: ['実装', '調査', '聞き取り', '聞き取り', '聞き取り'], reacts: ['聞き取り'] },
        { state: '線を選んでいる', what: '1 回目でカーソルに近いノードを選び、続きはそこから動いて、端で 1 回反応を出す', key: 'ArrowUp', path: ['設計', '競合の比較', '聞き取り', '聞き取り', '聞き取り'], reacts: ['聞き取り'] },
        // テスト →: 単体 と 結合 は、どちらも線の先で正面の 68。中心のずれは 16 と 10
        { state: '閉じた枝のノードを選んでいる', what: '子へ進むキーでも枝を開かずに動き続け、端で 1 回反応を出す', key: 'ArrowRight', path: ['テスト', '結合', '結合', '結合'], reacts: ['結合'] },
        { state: '閉じた枝のノードを選んでいて、子の側に何もない', what: '閉じた枝を 1 つも開かずに通り、端で 1 回反応を出す', key: 'ArrowLeft', path: ['実装', '企画', '企画', '企画'], reacts: ['企画'] },
        { state: '閉じた枝のノードを選んでいて、子の側に何もない', what: '枝を開かずに 1 回だけ反応を出す', key: 'ArrowRight', path: ['テスト', 'テスト', 'テスト'], reacts: ['テスト'] },
        { state: '薄くしたノードを選んでいる', what: '薄くしたノードも通りながら動き続ける', key: 'ArrowUp', path: UPWARD, reacts: ['聞き取り'] },
        { state: '名前が空の項目を選んでいる', what: '行き先がある間は動き、端で 1 回反応を出す', key: 'ArrowUp', path: ['結合', '単体', '単体', '単体'], reacts: ['単体'] },
        { state: '名前が空の項目を選んでいる', what: '端なので 1 回だけ反応を出す', key: 'ArrowDown', path: ['(空)', '(空)', '(空)'], reacts: [''] },
        { state: '反応の途中', what: '押したときに 1 回出し直し、押し続けの続きでは出さない', key: 'ArrowDown', path: ['バック', 'バック', 'バック', 'バック'], reacts: ['バック'] },
        { state: '押し続けの途中', what: '同じキーの続きなので、もう反応を出さない', key: 'ArrowDown', path: ['バック', 'バック', 'バック'], reacts: [] },
        { state: '動きを減らす設定', what: '端に着いた所で 1 回だけ光る', key: 'ArrowUp', path: UPWARD, reacts: ['聞き取り'] },
        { state: '辺が光っている途中', what: '押したときに 1 回光り直し、押し続けの続きでは光らない', key: 'ArrowDown', path: ['バック', 'バック', 'バック', 'バック'], reacts: ['バック'] },
    ];
    for (const { state, what, key, path, reacts } of HOLD_ROWS) {
        test(`@editor ${state}: ${key} を押し続けると、${what}`, async ({ page }) => {
            await enter(page, state);
            await holdReactions(page);
            const { folded, source, transform } = await look(page);
            const looks = await holding(page, key, path.length);
            expect(pathOf(looks)).toEqual(path);
            for (const [index, seen] of looks.entries()) expect(seen, `${index + 1} 回目`).toMatchObject({ folded, source, transform });
            await frames(page);
            expect(await startedReactions(page)).toEqual(reacts);
            // 出した反応は、押し続けの続きでは止まらない
            const isLight = state === '動きを減らす設定' || state === '辺が光っている途中';
            expect((await look(page)).reaction).toBe(isLight ? 'light' : 'moving');
            await expect(page.locator('#a .mdag-edge-light'), '光る辺の数').toHaveCount(isLight ? 1 : 0);
        });
    }

    test('@editor 図の外のノードを選んでいる: 押し続けると、動くたびに動いた先が見える所まで図が動き、端で 1 回反応を出す', async ({ page }) => {
        await enter(page, '図の外のノードを選んでいる');
        await evaluateEditor(page, ({ view }) => view.panBy(0, 600));
        const { k } = (await look(page)).transform;
        for (const label of UPWARD) {
            await page.keyboard.down('ArrowUp');
            expect(await selectionOf(page)).toBe(label);
            await expect.poll(() => isInside(page, label), `「${label}」が見える`).toBe(true);
        }
        expect((await look(page)).transform.k).toBe(k);
        expect(await startedReactions(page)).toEqual(['聞き取り']);
    });

    test('@editor メニューを隠している: 押し続けて動く間も、隠れたまま', async ({ page }) => {
        await enter(page, 'メニューを隠している');
        const looks = await holding(page, 'ArrowUp', UPWARD.length);
        expect(pathOf(looks)).toEqual(UPWARD);
        expect(looks.filter(({ hasMenu }) => hasMenu)).toEqual([]);
        await frames(page);
        expect((await look(page)).hasMenu).toBe(false);
    });

    for (const [state, key, reaction] of [
        ['1 つ選んでいる', 'ArrowDown', 'moving'],
        ['2 つ選んでいる', 'ArrowDown', 'moving'],
        ['図の外のノードを選んでいる', 'ArrowDown', 'moving'],
        ['閉じた枝のノードを選んでいる', 'ArrowDown', 'moving'],
        ['閉じた枝のノードを選んでいて、子の側に何もない', 'ArrowRight', 'moving'],
        ['薄くしたノードを選んでいる', 'ArrowDown', 'moving'],
        ['名前が空の項目を選んでいる', 'ArrowDown', 'moving'],
        ['メニューを隠している', 'ArrowDown', 'moving'],
        ['動きを減らす設定', 'ArrowDown', 'light'],
    ] as const) {
        test(`@editor ${state}: キーを離しても何も変わらず、押し直すと、また反応を出す`, async ({ page }) => {
            await enter(page, state);
            await holdReactions(page);
            const before = await look(page);
            await page.keyboard.down(key);
            await expectLook(page, before, { reaction }, '押したとき');
            await page.keyboard.up(key);
            await expectLook(page, before, { reaction }, '離したあと');
            expect(await startedReactions(page), '離したあとの反応の数').toHaveLength(1);
            await page.keyboard.down(key);
            await page.keyboard.up(key);
            await expectLook(page, before, { reaction }, '押し直したあと');
            expect(await startedReactions(page), '押し直したあとの反応の数').toHaveLength(2);
        });
    }

    test('@editor 何も選んでいない: 押したままだったキーを離しても、何も起きない', async ({ page }) => {
        await enter(page, '何も選んでいない');
        const before = await look(page);
        await page.keyboard.down('ArrowUp');
        await page.keyboard.press('Escape');
        await expectLook(page, before, {}, '前提: 何も選んでいない');
        await page.keyboard.up('ArrowUp');
        await expectLook(page, before, {}, '離したあと');
        expect(await startedReactions(page)).toEqual([]);
    });

    for (const state of ['グループを選んでいる', '線を選んでいる'] as const) {
        test(`@editor ${state}: 押したままだったキーを離しても、何も変わらない`, async ({ page }) => {
            await enter(page, state);
            const before = await look(page);
            await page.keyboard.down('ArrowUp');
            await STATES[state].setup(page);
            await expectLook(page, before, {}, '前提: 選び直した');
            await page.keyboard.up('ArrowUp');
            await expectLook(page, before, {}, '離したあと');
            expect(await startedReactions(page)).toEqual([]);
        });
    }
});

test.describe('反応の途中と、押し続けの途中の矢印キー', () => {
    test('@editor 反応の途中: 行き先のあるキーで動くと、前のノードは元の位置に戻っている', async ({ page }) => {
        for (const key of ['ArrowUp', 'Shift+ArrowUp']) {
            await enter(page, '反応の途中');
            const rest = await places(page);
            await toFarthest(page);
            expect(moves(rest, await places(page)), '前提: ずれている').toHaveProperty('箱 バック', [0, 6]);
            await page.keyboard.press(key);
            expect(await look(page), key).toMatchObject(MOVED);
            expect(moves(rest, await places(page)), key).toEqual({});
        }
    });

    test('@editor 反応の途中: 行き先のないキーを何度押し直しても、初めから出し直し、位置はずれていかない', async ({ page }) => {
        for (const key of ['ArrowDown', 'Shift+ArrowDown']) {
            await enter(page, '反応の途中');
            const rest = await places(page);
            for (let count = 1; count <= 5; count += 1) {
                await toFarthest(page);
                expect(moves(rest, await places(page)), `${key} の ${count} 回目の、いちばん遠い所`).toHaveProperty('箱 バック', [0, 6]);
                await page.keyboard.press(key);
                expect(moves(rest, await places(page)), `${key} の ${count} 回目の、初め`).toEqual({});
            }
            expect(await startedReactions(page), key).toHaveLength(5);
            expect(await runToEnd(page)).toBe(true);
            expect(moves(rest, await places(page)), `${key} のあと`).toEqual({});
        }
    });

    for (const state of ['反応の途中', '辺が光っている途中'] as const) {
        test(`@editor ${state}: キーを離しても、終わりまで続く`, async ({ page }) => {
            await enter(page, state);
            const before = await look(page);
            await page.keyboard.down('ArrowDown');
            await page.keyboard.up('ArrowDown');
            await expectLook(page, before, {}, '離したあと');
            expect(await runToEnd(page)).toBe(true);
            await expectLook(page, before, { reaction: 'none' }, '終わったあと');
            expect(await startedReactions(page)).toEqual(['バック']);
        });
    }

    test('@editor 押し続けの途中: ほかのキーを新しく押すと、反応を止めて動く。Shift つきでも同じ', async ({ page }) => {
        for (const key of ['ArrowUp', 'Shift+ArrowUp']) {
            await enter(page, '押し続けの途中');
            const [before, rest] = [await look(page), await places(page)];
            await toFarthest(page);
            expect(moves(rest, await places(page)), '前提: ずれている').toHaveProperty('箱 バック', [0, 6]);
            await page.keyboard.press(key);
            await expectLook(page, before, MOVED, key);
            expect(moves(rest, await places(page)), key).toEqual({});
            await page.keyboard.up('ArrowDown');
        }
    });

    // 単体 は、上にも右にも行き先がない。上にあるのは、左へ 200 を超えて離れたノードだけ
    test('@editor 押し続けの途中: 同じキーの続きでは出さず、ほかの行き先のないキーを新しく押したら出す', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await clickNode(page, '結合');
        await holdReactions(page);
        expect(pathOf(await holding(page, 'ArrowUp', 4))).toEqual(['単体', '単体', '単体', '単体']);
        expect(await startedReactions(page), '同じキーの続き').toEqual(['単体']);
        const rest = await places(page);
        await page.keyboard.press('ArrowRight');
        expect(await startedReactions(page), 'ほかのキー').toEqual(['単体', '単体']);
        await toFarthest(page);
        expect(moves(rest, await places(page))).toHaveProperty('箱 単体', [6, 0]);
        expect(await selectionOf(page)).toBe('単体');
        await page.keyboard.up('ArrowUp');
    });

    test('@editor 押し続けの途中: Shift を足した続きでも、もう出さず、出した反応は終わりまで続く', async ({ page }) => {
        await enter(page, '押し続けの途中');
        const before = await look(page);
        await page.keyboard.down('Shift');
        await holding(page, 'ArrowDown', 3);
        await expectLook(page, before, {}, 'Shift を足した続き');
        expect(await startedReactions(page)).toEqual([]);
        expect(await runToEnd(page)).toBe(true);
        await page.keyboard.up('Shift');
        await page.keyboard.up('ArrowDown');
    });

    test('@editor 押し続けの途中: キーを離しても反応は終わりまで続き、押し直すと、また 1 回出る', async ({ page }) => {
        await enter(page, '押し続けの途中');
        const before = await look(page);
        await page.keyboard.up('ArrowDown');
        await expectLook(page, before, {}, '離したあと');
        expect(await startedReactions(page)).toEqual([]);
        expect(await runToEnd(page)).toBe(true);
        await holding(page, 'ArrowDown', 3);
        expect(await startedReactions(page), '押し直したあと').toEqual(['バック']);
        await page.keyboard.up('ArrowDown');
    });

    test('@editor 動きを減らす設定: 行き先がなければ、何も動かさずに下の辺だけが光り、消える', async ({ page }) => {
        await enter(page, '動きを減らす設定');
        await holdReactions(page);
        await frames(page);
        const rest = await places(page, ALL_PARTS);
        await page.keyboard.press('ArrowDown');
        await toFarthest(page);
        expect(moves(rest, await places(page, ALL_PARTS))).toEqual({});
        const light = await page.locator('#a .mdag-edge-light').boundingBox();
        const box = await boxOf(page, 'バック');
        expect(Math.abs((light?.y ?? NaN) - box.y - box.height), '光る辺は、箱の下の辺のそばにある').toBeLessThan(15);
        expect(await runToEnd(page)).toBe(true);
        await expect(page.locator('#a .mdag-edge-light')).toHaveCount(0);
    });
});

test.describe('ドラッグの途中', () => {
    interface Drag {
        name: string;
        start(page: Page): Promise<void>;
        // 続いている間だけ出ている要素
        shown: string;
    }
    const DRAGS: Drag[] = [
        { name: '付け替え', start: (page) => enter(page, 'ドラッグの途中'), shown: '.mdag-editor-ghost' },
        {
            name: '線を引く',
            start: async (page) => {
                await enter(page, '1 つ選んでいる');
                const dot = await page.locator('#a [data-handle="link"]').boundingBox();
                if (!dot) throw new Error('線を引く点がない');
                await dragFrom(page, { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 });
            },
            shown: '.mdag-editor-link-preview',
        },
        {
            name: '範囲選択',
            start: async (page) => {
                await enter(page, '1 つ選んでいる');
                await dragFrom(page, BLANK);
            },
            shown: '.mdag-editor-marquee',
        },
    ];
    for (const { name, start, shown } of DRAGS) {
        const begin = async (page: Page): Promise<Look> => {
            await start(page);
            await expect(page.locator(`#a ${shown}`), 'ドラッグの途中').toBeVisible();
            const before = await look(page);
            expect(before.selection).toBe('バック');
            return before;
        };

        test(`@editor ドラッグの途中 (${name}): 選択だけが動いてドラッグは続き、行き先がなくても反応を出さない。Shift つきでも同じ`, async ({ page }) => {
            for (const shift of ['', 'Shift+']) {
                const before = await begin(page);
                await page.keyboard.press(`${shift}ArrowDown`);
                await expectLook(page, before, {}, `${shift}ArrowDown`);
                await page.keyboard.press(`${shift}ArrowUp`);
                await expectLook(page, before, { selection: 'フロント', hasMenu: false }, `${shift}ArrowUp`);
                expect(await startedReactions(page)).toEqual([]);
                await expect(page.locator(`#a ${shown}`)).toBeVisible();
                await page.keyboard.press('Escape');
                await page.mouse.up();
            }
        });

        test(`@editor ドラッグの途中 (${name}): 押し続けると選択だけが動き続け、端でも反応を出さない。離しても何も変わらない`, async ({ page }) => {
            const before = await begin(page);
            expect(pathOf(await holding(page, 'ArrowUp', UPWARD.length))).toEqual(UPWARD);
            const held = { ...before, selection: '聞き取り', hasMenu: false };
            await expectLook(page, held, {}, '押し続けたあと');
            await page.keyboard.up('ArrowUp');
            await expectLook(page, held, {}, '離したあと');
            expect(await startedReactions(page)).toEqual([]);
            await expect(page.locator(`#a ${shown}`)).toBeVisible();
        });

        test(`@editor ドラッグの途中 (${name}): マウスを動かすとドラッグが続き、隠れていたメニューが出る`, async ({ page }) => {
            const before = await begin(page);
            await page.keyboard.press('ArrowUp');
            await expectLook(page, before, { selection: 'フロント', hasMenu: false }, '前提: 隠れている');
            await page.mouse.move(BLANK.x + 100, BLANK.y + 50);
            await expectLook(page, before, { selection: 'フロント', hasMenu: true }, '動かしたあと');
            await expect(page.locator(`#a ${shown}`)).toBeVisible();
        });
    }
});

test.describe('配置の動きの途中の矢印キー', () => {
    // 動きが終わるまで時計を進める
    const finishMoving = (page: Page): Promise<void> => page.clock.runFor(1000);

    for (const [state, what] of [
        ['配置の動きの途中', '行き先があれば待たずに動き、なければ動きが終わってから 1 回反応を出す'],
        ['反応を待っている', '行き先のあるキーですぐ動いて待っていた反応は出さず、行き先のないキーなら動きが終わってから 1 回だけ出す'],
    ] as const) {
        test(`@editor ${state}: ${what}。Shift つきでも同じ`, async ({ page }) => {
            for (const shift of ['', 'Shift+']) {
                await enter(page, state);
                const before = await look(page);
                await page.keyboard.press(`${shift}ArrowUp`);
                expect(await look(page), `${shift}ArrowUp`).toEqual({ ...before, selection: 'フロント', hasMenu: false });
                await finishMoving(page);
                expect(await startedReactions(page), `${shift}ArrowUp の反応`).toEqual([]);

                await enter(page, state);
                await page.keyboard.press(`${shift}ArrowDown`);
                await expectLook(page, before, {}, `${shift}ArrowDown`, true);
                expect(await startedReactions(page), '図が動いている間').toEqual([]);
                await finishMoving(page);
                await expect.poll(() => startedReactions(page), '動きが終わったあと').toEqual(['バック']);
                await finishMoving(page);
                expect(await startedReactions(page), '1 回だけ').toEqual(['バック']);
            }
        });
    }

    // 設計 の枝を閉じた図で測る。フロント ↑: 競合の比較 は正面で 60、設計 は (34 + 8) × 1.5 = 63 で同じ近さ。中心のずれが小さいのは 競合の比較
    test('@editor 配置の動きの途中: 押し続けると待たずに動き、端に着いたら、動きが終わってから 1 回だけ反応を出す', async ({ page }) => {
        for (const [key, path, reacts] of [
            ['ArrowUp', ['フロント', '競合の比較', '聞き取り', '聞き取り', '聞き取り'], ['聞き取り']],
            ['ArrowDown', ['バック', 'バック', 'バック'], ['バック']],
        ] as const) {
            await enter(page, '配置の動きの途中');
            expect(pathOf(await holding(page, key, path.length)), key).toEqual(path);
            expect(await startedReactions(page), '図が動いている間').toEqual([]);
            await finishMoving(page);
            await page.keyboard.down(key);
            await expect.poll(() => startedReactions(page), key).toEqual(reacts);
            await page.keyboard.up(key);
        }
    });

    test('@editor 配置の動きの途中: キーを離しても何も変わらない', async ({ page }) => {
        await enter(page, '配置の動きの途中');
        await page.keyboard.down('ArrowUp');
        const before = await look(page);
        await page.keyboard.up('ArrowUp');
        await expectLook(page, before, {}, '離したあと', true);
        await finishMoving(page);
        expect(await look(page)).toEqual(before);
        expect(await startedReactions(page)).toEqual([]);
    });

    test('@editor 反応を待っている: ほかの行き先のないキーを押し直すと、押し直したキーの反応だけを出す', async ({ page }) => {
        await enter(page, '反応を待っている');
        await holdReactions(page);
        await clickNode(page, '単体');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowRight');
        await finishMoving(page);
        await expect.poll(() => startedReactions(page)).toEqual(['単体']);
        const rest = await places(page);
        await page.evaluate(() => {
            for (const animation of (window as unknown as StateWindow).reactions()) animation.currentTime = 84;
        });
        expect(moves(rest, await places(page))).toHaveProperty('箱 単体', [6, 0]);
    });

    test('@editor 反応を待っている: 押し続けの続きでは増えず、離しても、動きが終わってから 1 回だけ出る', async ({ page }) => {
        await enter(page, '反応を待っている');
        const before = await look(page);
        await holding(page, 'ArrowDown', 4);
        expect(await startedReactions(page), '図が動いている間').toEqual([]);
        await page.keyboard.up('ArrowDown');
        await expectLook(page, before, {}, '離したあと', true);
        await finishMoving(page);
        await expect.poll(() => startedReactions(page)).toEqual(['バック']);
        await finishMoving(page);
        expect(await startedReactions(page), '1 回だけ').toEqual(['バック']);
    });
});

// 実装 →: フロント と バック は、どちらも線の先で正面の 68、中心のずれも同じ 13。来た道がなければ、上の フロント へ動く
test.describe('来た道', () => {
    test('@editor 来た道がある: 反対のキーで来たノードへ戻り、道がなければ近いノードへ動く。Shift つきでも同じ', async ({ page }) => {
        for (const key of ['ArrowRight', 'Shift+ArrowRight']) {
            await enter(page, '来た道がある');
            const before = await look(page);
            await page.keyboard.press(key);
            await expectLook(page, before, { selection: 'バック' }, key);
            await clickNode(page, '実装');
            await page.keyboard.press(key);
            expect(await selectionOf(page), `${key}。道がないとき`).toBe('フロント');
        }
    });

    // 調査 ↓: 線の向きのキーではないので近さで決まり、正面の 実装 95。上へ来たときに伸びた道が、着いた先が来たノードなので縮む
    test('@editor 来た道がある: ほかのノードへ動くと道が伸び、来たノードに近さで着くと 1 つ縮んで、その前の道で戻れる', async ({ page }) => {
        await enter(page, '来た道がある');
        for (const [key, label] of [
            ['ArrowUp', '調査'],
            ['ArrowDown', '実装'],
            ['ArrowRight', 'バック'],
        ] as const) {
            await page.keyboard.press(key);
            expect(await selectionOf(page), key).toBe(label);
        }
    });

    test('@editor 来た道がある: 行き先のないキーを押しても離しても、道は変わらない。Shift つきでも同じ', async ({ page }) => {
        for (const isShifted of [false, true]) {
            await enter(page, '来た道がある');
            await holdReactions(page);
            const before = await look(page);
            if (isShifted) await page.keyboard.down('Shift');
            await page.keyboard.down('ArrowDown');
            await page.keyboard.up('ArrowDown');
            if (isShifted) await page.keyboard.up('Shift');
            await expectLook(page, before, { reaction: 'moving' }, '行き先のないキー');
            expect(await startedReactions(page)).toEqual(['実装']);
            await page.keyboard.press('ArrowRight');
            expect(await selectionOf(page)).toBe('バック');
        }
    });

    test('@editor 来た道がある: 押し続けると、条件がそろう間は来た道を順に戻る', async ({ page }) => {
        await enter(page, '来た道がある');
        await page.keyboard.press('ArrowLeft');
        expect(await selectionOf(page)).toBe('企画');
        expect(pathOf(await holding(page, 'ArrowRight', 2))).toEqual(['実装', 'バック']);
        await page.keyboard.up('ArrowRight');
    });

    test('@editor 来た道がある: マウスを動かしても、選んでいるノードを押しても忘れず、ほかのノードか何もない所を押すと忘れる', async ({ page }) => {
        for (const [name, act, to] of [
            ['マウスを動かす', () => page.mouse.move(BLANK.x, BLANK.y), 'バック'],
            ['選んでいるノードを押す', () => clickNode(page, '実装'), 'バック'],
            ['ほかのノードを押して戻る', () => clickNode(page, '画面').then(() => clickNode(page, '実装')), 'フロント'],
            ['何もない所を押して選び直す', () => page.mouse.click(BLANK.x, BLANK.y).then(() => clickNode(page, '実装')), 'フロント'],
        ] as const) {
            await enter(page, '来た道がある');
            await act();
            expect(await selectionOf(page), name).toBe('実装');
            await page.keyboard.press('ArrowRight');
            expect(await selectionOf(page), name).toBe(to);
        }
    });

    test('@editor 来た道がある: Esc でドラッグをやめたら忘れず、付け替えたら忘れる', async ({ page }) => {
        await enter(page, '来た道がある');
        await dragFrom(page, await spotOf(page, '実装'));
        expect((await look(page)).isDragging).toBe(true);
        await page.keyboard.press('Escape');
        await page.mouse.up();
        expect(await look(page)).toMatchObject({ selection: '実装', isDragging: false });
        await page.keyboard.press('ArrowRight');
        expect(await selectionOf(page), 'Esc でやめたあと').toBe('バック');

        await enter(page, '来た道がある');
        const { source } = await look(page);
        const to = await spotOf(page, '競合の比較');
        await dragFrom(page, await spotOf(page, '実装'));
        await page.mouse.move(to.x, to.y, { steps: 3 });
        await page.mouse.up();
        const after = await look(page);
        expect(after).toMatchObject({ selection: '実装', isDragging: false });
        expect(after.source, '前提: 付け替えた').not.toBe(source);
        await page.keyboard.press('ArrowRight');
        expect(await selectionOf(page), '付け替えたあと').toBe('フロント');
    });
});

test.describe('マウス', () => {
    interface MouseRow {
        state: StateName;
        what: string;
        // それぞれの操作のあとに変わるもの。書かない操作は、その状態では起きない
        move: Change;
        // 選んでいるノードを押す
        same?: { node: string; change: Change };
        other: { node: string; change: Change };
        blank: Change;
        grab?: { node: string; change: Change };
        // マウスカーソルを動かしたあとに出る、待っていた反応
        reactsAfterMove?: string[];
    }
    const TO_SCREEN = { node: '画面', change: { selection: '画面', hasMenu: true } };
    const NOTHING = { selection: 'none', hasMenu: false };
    // メニューのことを決めていないとき
    const EITHER: unknown = expect.any(Boolean);
    const MOUSE_ROWS: MouseRow[] = [
        {
            state: '何も選んでいない',
            what: '動かしても、何もない所を押しても選ばないまま。ノードを押すと選んでメニューが出て、つかむと選んで動かせる',
            move: {},
            other: TO_SCREEN,
            blank: {},
            grab: { node: '画面', change: { selection: '画面', hasMenu: EITHER, isDragging: true } },
        },
        {
            state: '1 つ選んでいる',
            what: '動かしても、選んだノードを押しても変わらない。ほかのノードを押すとそちらを選び、何もない所では外れる。つかんでもメニューは出たまま',
            move: {},
            same: { node: 'バック', change: {} },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: 'バック', change: { isDragging: true } },
        },
        {
            state: '2 つ選んでいる',
            what: '動かしても変わらない。押したかつかんだノードだけの選択になり、何もない所では全部外れる',
            move: {},
            same: { node: '競合の比較', change: { selection: '競合の比較', hasMenu: EITHER } },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: '競合の比較', change: { selection: '競合の比較', hasMenu: EITHER, isDragging: true } },
        },
        {
            state: 'グループを選んでいる',
            what: '動かしても変わらない。押したかつかんだノードを選び、何もない所では外れる',
            move: {},
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: '画面', change: { selection: '画面', hasMenu: EITHER, isDragging: true } },
        },
        {
            state: '線を選んでいる',
            what: '動かしても変わらない。押したかつかんだノードを選び、何もない所では外れる',
            move: {},
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: '画面', change: { selection: '画面', hasMenu: EITHER, isDragging: true } },
        },
        {
            state: '図の外のノードを選んでいる',
            what: '動かしても変わらない。見えているノードを押すとそれを選び、何もない所では外れる',
            move: {},
            other: { node: '画面', change: { selection: '画面', hasMenu: EITHER } },
            blank: NOTHING,
        },
        {
            state: '閉じた枝のノードを選んでいる',
            what: 'どこを押しても、つかんでも、枝は閉じたまま',
            move: {},
            same: { node: '実装', change: {} },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: '実装', change: { isDragging: true } },
        },
        {
            state: '薄くしたノードを選んでいる',
            what: '動かしても、選んだノードを押しても変わらない。ほかのノードを押すとそれを選び、何もない所では外れる。薄いノードもつかめる',
            move: {},
            same: { node: 'バック', change: {} },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: 'バック', change: { isDragging: true } },
        },
        {
            state: '名前が空の項目を選んでいる',
            what: '動かすとメニューが出る。ほかのノードを押すとそれを選んでメニューが出て、何もない所では外れる',
            move: { hasMenu: true },
            other: TO_SCREEN,
            blank: NOTHING,
        },
        {
            state: '反応の途中',
            what: '動かしても反応は続き、メニューも出たまま。どこを押しても反応を止めてから、選ぶか、外すか、つかむ',
            move: {},
            same: { node: 'バック', change: { reaction: 'none' } },
            other: { node: '画面', change: { selection: '画面', hasMenu: true, reaction: 'none' } },
            blank: { ...NOTHING, reaction: 'none' },
            grab: { node: 'バック', change: { isDragging: true, reaction: 'none' } },
        },
        {
            state: '押し続けの途中',
            what: '動かすとメニューが出て、反応は続く。どこを押しても反応を止めてから、選ぶか、外すか、つかむ',
            move: { hasMenu: true },
            same: { node: 'バック', change: { hasMenu: true, reaction: 'none' } },
            other: { node: '画面', change: { selection: '画面', hasMenu: true, reaction: 'none' } },
            blank: { ...NOTHING, reaction: 'none' },
            grab: { node: 'バック', change: { hasMenu: true, isDragging: true, reaction: 'none' } },
        },
        {
            state: '配置の動きの途中',
            what: '動かしても、選んだノードを押しても変わらない。見えている所のノードを選ぶかつかみ、何もない所では外れる',
            move: {},
            same: { node: 'バック', change: {} },
            other: { node: '競合の比較', change: { selection: '競合の比較', hasMenu: EITHER } },
            blank: NOTHING,
            grab: { node: 'バック', change: { isDragging: true, hasMenu: EITHER } },
        },
        {
            state: 'メニューを隠している',
            what: '1px でも動かすとメニューが出る。動かさずに押しても、ほかのノードを押しても、つかんでも出て、何もない所では選択が外れて出ない',
            move: { hasMenu: true },
            same: { node: 'バック', change: { hasMenu: true } },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: 'バック', change: { hasMenu: true, isDragging: true } },
        },
        {
            state: '動きを減らす設定',
            what: '動かしても、選んだノードを押しても変わらない。ほかのノードを押すと選び、何もない所では外れ、つかめる',
            move: {},
            same: { node: 'バック', change: {} },
            other: TO_SCREEN,
            blank: NOTHING,
            grab: { node: 'バック', change: { isDragging: true } },
        },
        {
            state: '反応を待っている',
            what: '動かしただけなら待っていた反応は出る。どこかを押すと出さずに、選ぶか、外すか、つかむ',
            move: {},
            reactsAfterMove: ['バック'],
            same: { node: 'バック', change: {} },
            other: { node: '競合の比較', change: { selection: '競合の比較', hasMenu: EITHER } },
            blank: NOTHING,
            grab: { node: 'バック', change: { isDragging: true, hasMenu: EITHER } },
        },
        {
            state: '辺が光っている途中',
            what: '動かしても光は続く。どこを押しても光をすぐ消してから、選ぶか、外すか、つかむ',
            move: {},
            same: { node: 'バック', change: { reaction: 'none' } },
            other: { node: '画面', change: { selection: '画面', hasMenu: true, reaction: 'none' } },
            blank: { ...NOTHING, reaction: 'none' },
            grab: { node: 'バック', change: { isDragging: true, reaction: 'none' } },
        },
    ];
    for (const { state, what, move, same, other, blank, grab, reactsAfterMove = [] } of MOUSE_ROWS) {
        test(`@editor ${state}: ${what}`, async ({ page }) => {
            const { isMoving = false }: State = STATES[state];
            const steps: Array<{ name: string; act: () => Promise<unknown>; change: Change; reacts?: string[] }> = [
                {
                    name: 'マウスを動かす',
                    act: async () => {
                        // 1px だけでも動かしたことになる。メニューを隠している状態のカーソルは バック の上にある
                        const { x, y } = state === 'メニューを隠している' ? await spotOf(page, 'バック') : BLANK;
                        await page.mouse.move(x + 1, y);
                    },
                    change: move,
                    reacts: reactsAfterMove,
                },
                { name: `ほかの「${other.node}」を押す`, act: () => clickNode(page, other.node), change: other.change },
                { name: '何もない所を押す', act: () => page.mouse.click(BLANK.x, BLANK.y), change: blank },
            ];
            // 隠れているメニューは、マウスを動かしただけで出る。押したから出たことを見るために、動かさずに押す
            if (same) steps.push({ name: `選んでいる「${same.node}」を押す`, act: () => (state === 'メニューを隠している' ? pressHere(page) : clickNode(page, same.node)), change: same.change });
            if (grab) steps.push({ name: `「${grab.node}」をつかむ`, act: async () => dragFrom(page, await spotOf(page, grab.node)), change: grab.change });
            for (const { name, act, change, reacts = [] } of steps) {
                await enter(page, state);
                const before = await look(page);
                await act();
                await expectLook(page, before, change, name, isMoving);
                if (isMoving) await page.clock.runFor(1000);
                await expect.poll(() => startedReactions(page), `${name}。始まった反応`).toEqual(reacts);
                await page.mouse.up();
            }
        });
    }

    test('@editor 何も選んでいない: 次の矢印キーは、動かした先の位置から選ぶ。何もない所から始めるドラッグは範囲選択', async ({ page }) => {
        await enter(page, '何も選んでいない');
        const before = await look(page);
        const { x, y } = await spotOf(page, '単体');
        await page.mouse.move(x, y);
        await expectLook(page, before, {}, '動かしただけ');
        await page.keyboard.press('ArrowUp');
        await expectLook(page, before, { selection: '単体' }, '矢印キー');

        await enter(page, '何も選んでいない');
        await dragFrom(page, BLANK);
        await expect(page.locator('#a .mdag-editor-marquee')).toBeVisible();
        await expectLook(page, before, {}, '範囲選択の途中');
        await page.mouse.up();
    });

    test('@editor 1 つ選んでいる: 選んだノードを押してもメニューは動かず、ほかのノードを押すとメニューがそちらに出る', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await expectMenuAt(page, 'バック');
        const menu = page.locator('#a .mdag-editor-bar');
        const place = await menu.boundingBox();
        await clickNode(page, 'バック');
        await frames(page);
        expect(await menu.boundingBox()).toEqual(place);
        await clickNode(page, '画面');
        await expectMenuAt(page, '画面');
    });

    test('@editor メニューを隠している: 押したノードにメニューが出る', async ({ page }) => {
        await enter(page, 'メニューを隠している');
        await clickNode(page, '画面');
        await expectMenuAt(page, '画面');
    });

    test('@editor 押し続けの途中: マウスを動かしてメニューが出たあと、押し続けのまままた動けば、メニューは隠れる', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        const [first] = await holding(page, 'ArrowUp', 1);
        expect(first).toMatchObject({ selection: 'フロント', hasMenu: false });
        await page.mouse.move(BLANK.x, BLANK.y);
        await expect.poll(async () => (await look(page)).hasMenu, '動かしたあと').toBe(true);
        const [second] = await holding(page, 'ArrowUp', 1);
        expect(second).toMatchObject({ selection: 'API', hasMenu: false });
        await page.keyboard.up('ArrowUp');
    });

    for (const state of ['反応の途中', '押し続けの途中', '辺が光っている途中'] as const) {
        test(`@editor ${state}: マウスを動かしても、終わりまで続く`, async ({ page }) => {
            await enter(page, state);
            await page.mouse.move(BLANK.x, BLANK.y);
            await page.mouse.move(BLANK.x + 40, BLANK.y + 10, { steps: 3 });
            expect(await runToEnd(page)).toBe(true);
            await expect.poll(async () => (await look(page)).reaction).toBe('none');
            expect(await startedReactions(page)).toEqual([]);
        });
    }

    for (const state of ['反応の途中', '押し続けの途中'] as const) {
        test(`@editor ${state}: どこを押しても、つかんでも、ずれていたノードは元の位置に戻る`, async ({ page }) => {
            for (const [name, act, isGrabbed] of [
                ['選んでいるノードを押す', () => clickNode(page, 'バック'), false],
                ['ほかのノードを押す', () => clickNode(page, '画面'), false],
                ['何もない所を押す', () => page.mouse.click(BLANK.x, BLANK.y), false],
                [
                    'ずれてはみ出した所をつかむ',
                    async () => {
                        const { x, y, width, height } = await boxOf(page, 'バック');
                        await dragFrom(page, { x: x + width / 2, y: y + height - 3 });
                    },
                    true,
                ],
            ] as const) {
                await enter(page, state);
                const rest = await places(page);
                await toFarthest(page);
                expect(moves(rest, await places(page)), '前提: ずれている').toHaveProperty('箱 バック', [0, 6]);
                await act();
                expect(moves(rest, await places(page)), name).toEqual({});
                expect(await look(page), name).toMatchObject({ reaction: 'none', isDragging: isGrabbed });
                await page.mouse.up();
            }
        });
    }

    test('@editor 配置の動きの途中: 動き終えたあとの位置ではなく、いま見えている所のノードを押したことになる', async ({ page }) => {
        await enter(page, '配置の動きの途中');
        const at = await spotOf(page, '競合の比較');
        const goals = await evaluateEditor(page, ({ view }) => [...view.nodeRects(undefined, { settled: true })].map(([id, { x, y, width, height }]) => ({ id, x, y, width, height })));
        const under = goals.filter(({ x, y, width, height }) => x <= at.x && at.x <= x + width && y <= at.y && at.y <= y + height).map(({ id }) => id);
        expect(under, '前提: 動き終えたあとは、ほかのノードがそこに来る').toEqual([await nodeId(page, '聞き取り')]);
        await page.mouse.click(at.x, at.y);
        expect(await selectionOf(page)).toBe('競合の比較');
    });

    test('@editor 薄くしたノードを選んでいる: 行き先の薄いノードも、押して選べる', async ({ page }) => {
        await enter(page, '薄くしたノードを選んでいる');
        for (const label of ['バック', 'フロント']) await expect(page.locator(`#a .mdag-node[data-id="${await nodeId(page, label)}"]`), `前提: 「${label}」は薄い`).toHaveAttribute('data-dimmed', '');
        // バック のメニューが フロント に重なるので、先にほかのノードを選ぶ
        await clickNode(page, '画面');
        await clickNode(page, 'フロント');
        expect(await selectionOf(page)).toBe('フロント');
    });

    test('@editor 閉じた枝のノードを選んでいる: つかんで移すと、枝ごと移る', async ({ page }) => {
        await enter(page, '閉じた枝のノードを選んでいる');
        const to = await spotOf(page, '聞き取り');
        await dragFrom(page, await spotOf(page, '実装'));
        await page.mouse.move(to.x, to.y, { steps: 3 });
        await page.mouse.up();
        await expect.poll(async () => (await look(page)).source).toMatch(/- 聞き取り\n[^\n]*実装[^\n]*\n[^\n]*フロント\n[^\n]*バック\n- 競合の比較/);
    });
});

test.describe('矢印キーを受ける場所', () => {
    interface PlaceRow {
        name: string;
        what: string;
        // バック を選んで、その場所を用意する
        open(page: Page): Promise<void>;
        moved: Change;
        close?(page: Page): Promise<void>;
    }
    const PLACE_ROWS: PlaceRow[] = [
        {
            name: '検索バーを開いたまま、図にフォーカスがある',
            what: '検索バーは開いたまま',
            open: async (page) => {
                await enter(page, '1 つ選んでいる');
                await page.keyboard.press('ControlOrMeta+f');
                await expect(page.locator('#a .mdag-search-input')).toBeFocused();
                await page.locator('#a').focus();
                expect((await look(page)).hasSearch, '前提: 検索バーが開いている').toBe(true);
            },
            moved: MOVED,
        },
        {
            name: '既存のノードへ合流で相手を選ぶ途中',
            what: '動くと合流先を選ぶ途中は終わり、反応だけなら途中のまま',
            open: async (page) => {
                await enter(page, '2 つ選んでいる');
                await page.locator('#a .mdag-editor-bar').getByRole('button', { name: '既存のノードへ合流' }).click();
                await expect.poll(async () => (await look(page)).isJoining, '前提: 合流先を選ぶ途中').toBe(true);
            },
            moved: { ...MOVED, isJoining: false },
        },
        {
            name: 'Space を押している間',
            what: 'Space を離しても Markdown は変わらない',
            open: async (page) => {
                await enter(page, '1 つ選んでいる');
                await page.keyboard.down(' ');
            },
            moved: MOVED,
            close: async (page) => {
                const before = await look(page);
                await page.keyboard.up(' ');
                await expectLook(page, before, {}, 'Space を離したあと');
            },
        },
        {
            name: 'メニューのボタンにフォーカスがある',
            what: '図にフォーカスがあるときと同じ',
            open: async (page) => {
                await enter(page, '1 つ選んでいる');
                const button = page.locator('#a .mdag-editor-bar').getByRole('button').first();
                await button.focus();
                await expect(button).toBeFocused();
            },
            moved: MOVED,
        },
        {
            name: '動きなしで開いた図',
            what: '動きのある図と同じ',
            open: async (page) => {
                await mountFigure(page, documentOf(), { animate: false });
                await clickNode(page, 'バック');
            },
            moved: MOVED,
        },
    ];
    for (const { name, what, open, moved, close } of PLACE_ROWS) {
        test(`@editor ${name}: ふつうに動き、行き先がなければ反応を出し、押し続けても 1 回だけ出す。${what}`, async ({ page }) => {
            await open(page);
            await holdReactions(page);
            const before = await look(page);
            await page.keyboard.press('ArrowUp');
            await expectLook(page, before, moved, '行き先があるキー');
            expect(await startedReactions(page)).toEqual([]);
            await close?.(page);

            await open(page);
            await holdReactions(page);
            await holding(page, 'ArrowDown', 4);
            await expectLook(page, before, { reaction: 'moving' }, '行き先がないキーの押し続け');
            await page.keyboard.up('ArrowDown');
            expect(await startedReactions(page), '押し続けの反応は 1 回').toEqual(['バック']);
            await close?.(page);

            await open(page);
            await holdReactions(page);
            expect(pathOf(await holding(page, 'ArrowUp', UPWARD.length)), '端まで押し続ける').toEqual(UPWARD);
            await page.keyboard.up('ArrowUp');
            expect(await startedReactions(page), '端で 1 回').toEqual(['聞き取り']);
            await close?.(page);
        });
    }

    // 上から下の図の箱: 実装 x 941..1076 y 318..358、フロント x 762..1004 y 438..478、バック x 1046..1256 y 438..478、API x 640..693 y 514..554、
    //   テスト x 962..1056 y 586..626、単体 x 919..983 y 706..746、結合 x 1025..1089 y 706..746、名前が空の項目 x 1131 y 738
    test('@editor 上から下の図: 左から右の図と同じ決め方で動き、閉じた枝も開かず、行き先がなければ押した向きへ動いて戻る。端で 1 回だけ', async ({ page }) => {
        await mountFigure(page, documentOf('TB'));
        await holdReactions(page);
        await clickNode(page, '実装');
        // 実装 ↓: フロント と バック は線の先で正面の 40。中心のずれは 63 と 71。テスト ↓: 単体 と 結合 は 40 で、中心のずれは 29 と 24
        expect(pathOf(await holding(page, 'ArrowDown', 5))).toEqual(['フロント', 'テスト', '結合', '結合', '結合']);
        await page.keyboard.up('ArrowDown');
        expect(await startedReactions(page), '端で 1 回').toEqual(['結合']);

        await clickNode(page, 'バック');
        await frames(page);
        const rest = await places(page);
        await page.keyboard.press('ArrowRight');
        await toFarthest(page);
        expect(moves(rest, await places(page)), '右に行き先がない').toHaveProperty('箱 バック', [6, 0]);
        expect(await runToEnd(page)).toBe(true);
        expect(moves(rest, await places(page)), '戻ったあと').toEqual({});

        await holdReactions(page);
        await foldOnly(page, '調査', '設計', '実装', 'テスト');
        await clickNode(page, '実装');
        const before = await look(page);
        await page.keyboard.press('ArrowDown');
        await expectLook(page, before, { selection: 'テスト', hasMenu: false }, '閉じた枝から下へ');
        await page.keyboard.press('ArrowDown');
        await expectLook(page, before, { selection: 'テスト', hasMenu: false, reaction: 'moving' }, '閉じた枝の下に行き先がない');
    });

    // 開発 の枠の中だけ左から右。実装 x 774..909 y 378..418、フロント x 1046..1288 y 352..392、バック x 1046..1256 y 404..444、企画 x 824..888 y 188..228
    test('@editor 上から下の図の中の、左から右の枠: 同じ決め方で動き、閉じた枝も開かず、行き先がなければ押した向きへ動いて戻る。端で 1 回だけ', async ({ page }) => {
        await mountFigure(page, documentOf('TB').replace('boundary: true', 'boundary: true, direction: LR'));
        await holdReactions(page);
        await clickNode(page, '実装');
        // フロント と バック は線の先で正面の 68、中心のずれも同じ 13 なので、上の フロント
        for (const [key, label] of [
            ['ArrowRight', 'フロント'],
            ['ArrowDown', 'バック'],
        ] as const) {
            await page.keyboard.press(key);
            expect(await selectionOf(page), key).toBe(label);
        }
        await frames(page);
        const rest = await places(page);
        await page.keyboard.press('ArrowRight');
        await toFarthest(page);
        expect(moves(rest, await places(page)), '右に行き先がない').toHaveProperty('箱 バック', [6, 0]);
        // フロント ↑: 企画 はすき間 62、左へ 79 で (62 + 158) × 1.5 = 330。調査 はほぼ真横で外れる
        expect(pathOf(await holding(page, 'ArrowUp', 4))).toEqual(['フロント', '企画', '企画', '企画']);
        await page.keyboard.up('ArrowUp');
        expect(await startedReactions(page), '端で 1 回ずつ').toEqual(['バック', '企画']);

        await foldOnly(page, '実装');
        await clickNode(page, '実装');
        const before = await look(page);
        await page.keyboard.press('ArrowRight');
        await expectLook(page, before, { reaction: 'moving' }, '閉じた枝の子の側に行き先がない');
    });

    test('@editor 差分を表示している図: 消えたノードの残像には止まらず、いまのノードへ動き、端で 1 回だけ反応を出す', async ({ page }) => {
        const ghosts = page.locator('#a .mdag-diff-ghost');
        await mountFigure(page, documentOf().replace('- API\n', ''), { diffFrom: documentOf() });
        await holdReactions(page);
        await expect(ghosts, '前提: 残像').toHaveText([/API/]);
        const [ghost, screen] = [await ghosts.locator('.mdag-box').boundingBox(), await boxOf(page, '画面')];
        expect(ghost?.y, '前提: 残像は 画面 の下にある').toBeGreaterThan(screen.y);
        await clickNode(page, '画面');
        // 残像を数えなければ、画面 ↓ は正面の フロント 60
        expect(pathOf(await holding(page, 'ArrowDown', 5))).toEqual(['フロント', 'バック', 'バック', 'バック', 'バック']);
        await page.keyboard.up('ArrowDown');
        expect(await startedReactions(page), '端で 1 回').toEqual(['バック']);

        await mountFigure(page, documentOf().replace('- [ ] バック\n', ''), { diffFrom: documentOf() });
        await holdReactions(page);
        await expect(ghosts, '前提: 残像').toHaveText([/バック/]);
        await clickNode(page, 'フロント');
        const before = await look(page);
        await page.keyboard.press('ArrowDown');
        await expectLook(page, before, { reaction: 'moving' }, '残像のほかに行き先がない');
        expect(await startedReactions(page)).toEqual(['フロント']);
    });
});

test.describe('矢印キーを受けない場所', () => {
    // 4 つのキーを押し、行き先のある ↑ とない ↓ は押し続けて、図の側が何も変わらないことを見る
    async function expectIgnored(page: Page, before: Look): Promise<void> {
        for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
            await page.keyboard.press(key);
            await expectLook(page, before, {}, key);
        }
        for (const key of ['ArrowUp', 'ArrowDown'] as const) {
            await holding(page, key, 4);
            await page.keyboard.up(key);
            await expectLook(page, before, {}, `${key} の押し続け`);
        }
        expect(await startedReactions(page), '反応').toEqual([]);
    }
    // フォーカスのある入力欄のカーソルの位置。入力欄でなければ null
    const caretOf = (page: Page): Promise<number | null> =>
        page.evaluate(() => {
            const active = document.activeElement;
            return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null;
        });
    const expectNotPrevented = (page: Page): Promise<void> =>
        expect.poll(() => page.evaluate(() => (window as unknown as StateWindow).isDefaultPrevented), 'ブラウザの既定の動きを止めない').toBe(false);

    test('@editor 閲覧のモード: 矢印キーを押しても、押し続けても、何もしない', async ({ page }) => {
        await mountFigure(page, documentOf(), { mode: 'view' });
        await clickNode(page, 'バック');
        await page.locator('#a').focus();
        const before = await look(page);
        expect(before).toMatchObject({ mode: 'view', selection: 'none' });
        await expectIgnored(page, before);
        await expectNotPrevented(page);

        // 編集のモードで選んでから切り替える
        await mountFigure(page, documentOf(), { mode: 'switch' });
        await evaluateEditor(page, (editor) => editor.setMode('edit'));
        await clickNode(page, 'バック');
        expect(await selectionOf(page)).toBe('バック');
        await evaluateEditor(page, (editor) => editor.setMode('view'));
        await page.locator('#a').focus();
        const switched = await look(page);
        expect(switched.mode).toBe('view');
        await expectIgnored(page, switched);
        await expectNotPrevented(page);
    });

    test('@editor 名前の入力の中: 入力欄のカーソルが動き、選択は変わらず、反応も出ない。日本語の変換中でも同じ', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await page.keyboard.press('Enter');
        const input = page.locator('#a .mdag-editor-name-input[data-for="node"]');
        await expect(input).toBeFocused();
        const before = await look(page);
        expect(before).toMatchObject({ selection: 'バック', hasNameInput: true });
        await page.keyboard.press('ArrowLeft');
        expect(await caretOf(page), '←').toBe(0);
        await page.keyboard.press('ArrowRight');
        expect(await caretOf(page), '→').toBe(1);
        await expectIgnored(page, before);
        await expectNotPrevented(page);
        for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
            await input.evaluate((element, key) => element.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true })), key);
            await expectLook(page, before, {}, `変換中の ${key}`);
        }
        expect(await startedReactions(page), '変換中の反応').toEqual([]);
    });

    test('@editor 詳細の入力の中: 入力欄のカーソルが動き、選択は変わらず、反応も出ない', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await page.keyboard.press('d');
        await expect.poll(() => caretOf(page), '入力欄にフォーカスがある').not.toBeNull();
        await page.keyboard.insertText('概要\n予定');
        expect(await caretOf(page)).toBe(5);
        const before = await look(page);
        expect(before.selection).toBe('バック');
        await page.keyboard.press('ArrowLeft');
        expect(await caretOf(page), '←').toBe(4);
        await page.keyboard.press('ArrowUp');
        expect(await caretOf(page), '↑ で前の行へ').toBe(1);
        await expectIgnored(page, before);
        await expectNotPrevented(page);
    });

    test('@editor タグのパネルの中: キーはパネルのもので、選択は変わらず、反応も出ない', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await page.keyboard.press('t');
        const panel = page.locator('#a .mdag-editor-tag-panel');
        await expect(panel).toBeVisible();
        await expect.poll(() => caretOf(page), '入力欄にフォーカスがある').not.toBeNull();
        await page.keyboard.insertText('owner');
        const before = await look(page);
        expect(before.selection).toBe('バック');
        await page.keyboard.press('ArrowLeft');
        expect(await caretOf(page), '←').toBe(4);
        await expectIgnored(page, before);
        await expect(panel).toBeVisible();
    });

    test('@editor 検索の入力欄の中: ↑ と ↓ は検索のもので、選択は変わらず、反応も出ない', async ({ page }) => {
        await enter(page, '1 つ選んでいる');
        await page.keyboard.press('ControlOrMeta+f');
        const input = page.locator('#a .mdag-search-input');
        await expect(input).toBeFocused();
        // フロント と テスト
        await page.keyboard.insertText('ト');
        const count = page.locator('#a .mdag-search-count');
        await expect(count).toHaveText('1 / 2');
        // 検索が、見つけたノードの見える所まで図を動かすことはある
        const before = await look(page);
        const same = { transform: expect.any(Object) };
        expect(before).toMatchObject({ selection: 'バック', hasSearch: true });
        for (const [key, text] of [
            ['ArrowDown', '2 / 2'],
            ['ArrowUp', '1 / 2'],
        ] as const) {
            await page.keyboard.press(key);
            await expect(count, key).toHaveText(text);
            await expectLook(page, before, same, key);
        }
        for (const key of ['ArrowUp', 'ArrowDown'] as const) {
            await holding(page, key, 4);
            await page.keyboard.up(key);
            await expectLook(page, before, same, `${key} の押し続け`);
        }
        expect(await startedReactions(page)).toEqual([]);
        await expect(input).toBeFocused();
    });

    test('@editor ページのほかの入力欄にフォーカスがある: 図は受けず、反応も出ない。押し続けたまま図に届いたら、端に着くまで動いたときだけ反応を出す', async ({ page }) => {
        const open = async (): Promise<void> => {
            await enter(page, '1 つ選んでいる');
            await page.evaluate(() => {
                const input = document.createElement('input');
                input.id = 'outside';
                input.value = '計画';
                // 図の下に並べると、フォーカスでページがスクロールする
                Object.assign(input.style, { position: 'fixed', right: '0', bottom: '0' });
                document.body.append(input);
            });
            await page.locator('#outside').focus();
        };
        await open();
        await expectIgnored(page, await look(page));
        await expectNotPrevented(page);

        for (const [key, path, reacts] of [
            ['ArrowDown', ['バック', 'バック', 'バック'], []],
            ['ArrowUp', UPWARD, ['聞き取り']],
        ] as const) {
            await open();
            await page.keyboard.down(key);
            expect(await selectionOf(page), '入力欄で押し始めた').toBe('バック');
            await page.locator('#a').focus();
            expect(pathOf(await holding(page, key, path.length)), key).toEqual(path);
            await page.keyboard.up(key);
            await frames(page);
            expect(await startedReactions(page), key).toEqual(reacts);
        }
    });
});
