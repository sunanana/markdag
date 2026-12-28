// 見る人がドラッグやホイールをしている途中に、アプリが図を差し替える、枝を閉じる、設定を替えるときと、
// 検索が図を動かしている途中に、見る人がドラッグやホイールをするとき、見る人が押している間に検索が図を動かすときの動き。最後に、2 つの配布物の図と、型を通さない呼び出しの値の扱い。
// 置き場の値は文字の幅で変わるので、割り込みの直後の表示位置からの差と、カーソルの下の図の点で見る
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { ViewTransform } from '../src/core';
import { getTransform, openPanZoom, pass, roll, SOURCE, spotOf, take, type Moved, type Note, type PanZoomWindow, type Point } from './pan-zoom-probe';

const moves = (notes: Note[]): Moved[] => notes.filter((note): note is Moved => Array.isArray(note));
const near = (value: number): unknown => expect.closeTo(value, 4);
const nearTransform = ({ x, y, k }: ViewTransform): unknown => ({ x: near(x), y: near(y), k: near(k) });
// 点の下にある図の点
const under = ({ x, y, k }: ViewTransform, point: Point): Point => ({ x: (point.x - x) / k, y: (point.y - y) / k });

const LONGER = SOURCE.replace('- A1\n', '- A1 の名前を長くしたもの\n- 足した行\n');

// アプリがすること
const APP: Array<{ name: string; edit?: boolean; act: (args: { LONGER: string; SOURCE: string }) => void }> = [
    { name: 'ドキュメントの差し替え', act: ({ LONGER }) => (window as unknown as PanZoomWindow).pz.updates.a!(LONGER) },
    { name: '差分のある図への差し替え', act: ({ LONGER, SOURCE }) => (window as unknown as PanZoomWindow).pz.updates.a!(LONGER, SOURCE) },
    { name: '枝を閉じる', act: () => (window as unknown as PanZoomWindow).pz.views.a!.setFolded([2]) },
    { name: '全体表示', act: () => (window as unknown as PanZoomWindow).pz.views.a!.fit() },
    { name: 'dragToPan を middle に', act: () => (window as unknown as PanZoomWindow).pz.views.a!.setOptions({ dragToPan: 'middle' }) },
    { name: 'interaction を edit に', act: () => (window as unknown as PanZoomWindow).pz.views.a!.setOptions({ interaction: 'edit' }) },
    { name: 'GUI 編集での差し替え', edit: true, act: ({ LONGER }) => (window as unknown as PanZoomWindow).pz.updates.a!(LONGER) },
];

test.describe('見る人の操作の途中に、アプリが図を変える', () => {
    for (const { name, edit = false, act } of APP) {
        // GUI 編集の選択ツールでは、主ボタンは範囲の選択なので、中ボタンでパンする
        const button = edit ? 'middle' : 'left';

        test(`ドラッグの途中の${name}: 続きのドラッグは、そのときの位置から動く`, async ({ page }) => {
            await openPanZoom(page, [{ edit }]);
            const blank = await spotOf(page, '何もない所');
            await page.mouse.move(blank.x, blank.y);
            await page.mouse.down({ button });
            await page.mouse.move(blank.x - 10, blank.y - 5);
            await page.evaluate(act, { LONGER, SOURCE });
            await pass(page, 400);
            const left = await getTransform(page);
            await take(page);
            await page.mouse.move(blank.x - 30, blank.y - 12);
            await page.mouse.up({ button });
            const moved = { ...left, x: left.x - 20, y: left.y - 7 };
            expect(moves(await take(page))).toEqual([['a', near(moved.x), near(moved.y), near(moved.k), true]]);
            await page.mouse.move(blank.x - 60, blank.y - 40);
            await pass(page, 400);
            expect(await getTransform(page)).toEqual(nearTransform(moved));
        });

        test(`ホイールの続きの途中の${name}: 次のホイールでも、カーソルの下の場所は動かない`, async ({ page }) => {
            await openPanZoom(page, [{ edit }]);
            const at = await spotOf(page, '何もない所');
            await roll(page, at, { deltaY: -100 });
            await page.evaluate(act, { LONGER, SOURCE });
            await pass(page, 40);
            const left = await getTransform(page);
            await take(page);
            await roll(page, at, { deltaY: -100 });
            const zoomed = await getTransform(page);
            expect(moves(await take(page)).map(([, , , , byUser]) => byUser)).toEqual([true]);
            expect(zoomed.k / left.k).toBeCloseTo(2 ** 0.2, 6);
            const { x, y } = under(left, at);
            expect(under(zoomed, at)).toEqual({ x: near(x), y: near(y) });
            await pass(page, 400);
            expect(await getTransform(page)).toEqual(nearTransform(zoomed));
        });
    }
});

test.describe('検索が図を動かしている途中に、見る人が図を動かす', () => {
    // 一致を画面の外に置いて検索し、移動の途中まで進める
    async function slideHalfway(page: Page): Promise<ViewTransform> {
        await openPanZoom(page, [{ transform: { x: -2000, y: 100, k: 1 }, options: { animate: true } }]);
        await page.evaluate(() => {
            const { lab, pz } = window as unknown as PanZoomWindow;
            lab.core.attachSearch(pz.views.a!).open();
        });
        await page.keyboard.type('B1');
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 1');
        await pass(page, 100);
        const middle = await getTransform(page);
        const seen = moves(await take(page));
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every(([, , , , byUser]) => !byUser)).toBe(true);
        expect(middle.x).toBeGreaterThan(-2000);
        return middle;
    }

    test('割り込みがなければ、移動は続く', async ({ page }) => {
        const middle = await slideHalfway(page);
        await pass(page, 400);
        expect((await getTransform(page)).x).toBeGreaterThan(middle.x + 50);
    });

    test('ドラッグで動かすと、検索の移動はそこで終わり、離したあとも戻らない', async ({ page }) => {
        await slideHalfway(page);
        const blank = await spotOf(page, '何もない所');
        await page.mouse.move(blank.x, blank.y);
        await page.mouse.down();
        const pressed = await getTransform(page);
        await page.mouse.move(blank.x + 7, blank.y - 3);
        await pass(page, 100);
        await page.mouse.move(blank.x + 25, blank.y - 9);
        await page.mouse.up();
        await pass(page, 600);
        const moved = { ...pressed, x: pressed.x + 25, y: pressed.y - 9 };
        expect(await getTransform(page)).toEqual(nearTransform(moved));
        expect(moves(await take(page))).toEqual([
            ['a', near(pressed.x + 7), near(pressed.y - 3), 1, true],
            ['a', near(moved.x), near(moved.y), 1, true],
        ]);
    });

    test('ホイールで拡大すると、検索の移動はそこで終わり、続きの待ちが切れても戻らない', async ({ page }) => {
        const middle = await slideHalfway(page);
        const at = await spotOf(page, '何もない所');
        await roll(page, at, { deltaY: -100 });
        const zoomed = await getTransform(page);
        const { x, y } = under(middle, at);
        expect(under(zoomed, at)).toEqual({ x: near(x), y: near(y) });
        await pass(page, 600);
        expect(await getTransform(page)).toEqual(zoomed);
        expect(moves(await take(page))).toEqual([['a', near(zoomed.x), near(zoomed.y), near(zoomed.k), true]]);
    });
});

test.describe('見る人が押している間に、検索が図を動かす', () => {
    // 図の何もない所を押したまま、一致を画面の外に置いて検索し、移り終えるまで進める。戻り値は、その間の表示位置の知らせ
    async function searchWhilePressing(page: Page, k: number): Promise<Moved[]> {
        await page.evaluate((k) => (window as unknown as PanZoomWindow).pz.draw({ transform: { x: -2000, y: 100, k }, options: { animate: true } }), k);
        await pass(page, 3000);
        const blank = await spotOf(page, '何もない所');
        await page.mouse.move(blank.x, blank.y);
        await page.mouse.down();
        await page.evaluate(() => {
            const { lab, pz } = window as unknown as PanZoomWindow;
            lab.core.attachSearch(pz.views.a!).open();
        });
        await take(page);
        await page.keyboard.type('B1');
        await expect(page.locator('.mdag-search-count')).toHaveText('1 / 1');
        await pass(page, 600);
        const seen = moves(await take(page));
        expect(seen.length).toBeGreaterThan(2);
        return seen;
    }

    test('検索が動かした分は、見る人の操作として知らせない', async ({ page }) => {
        await openPanZoom(page, []);
        const seen = await searchWhilePressing(page, 1);
        expect(seen.filter(([, , , , byUser]) => byUser)).toEqual([]);
    });

    // 検索は、行き先を測るために、いったん行き先の倍率にしてから元の倍率へ戻す。その行き来は、見る人のズームではない
    test('行き先を測る間の倍率の行き来では、箱の文字を代わりの絵にしない', async ({ page }) => {
        await openPanZoom(page, []);
        // 大きな文字の図では、行き先でも、代わりの絵を使う倍率になる
        await page.addStyleTag({ content: '.mdag-node, .mdag-node * { font-size: 80px !important; }' });
        await page.evaluate(() => {
            const target = window as unknown as PanZoomWindow & { marks: string[] };
            target.marks = [];
            new MutationObserver((records) => {
                for (const { target: figure } of records) target.marks.push((figure as Element).hasAttribute('data-lod') ? '付いた' : '外れた');
            }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-lod'] });
        });
        const seen = await searchWhilePressing(page, 0.12);
        // 倍率が変わる移り方になっている (空回りしていない)
        expect(seen.at(-1)![3]).toBeGreaterThan(0.12);
        expect(await page.evaluate(() => (window as unknown as { marks: string[] }).marks)).toEqual([]);
    });
});

// 同じページで、アプリと部品が別々の配布物の図を描いているとき
test('2 つの配布物で描いた 2 つの図を、違うボタンで同時に押すと、動くのは 1 つだけになる', async ({ page, browserName }) => {
    await openPanZoom(page, []);
    const drawIn = async (name: string, file: string): Promise<void> => {
        await page.addScriptTag({ path: resolve('dist', file) });
        await page.evaluate(
            async ({ name, SOURCE }) => {
                const target = window as unknown as PanZoomWindow & { markdag: typeof import('../src/core') };
                await target.markdag.init();
                const host = document.body.appendChild(document.createElement('div'));
                host.id = name;
                host.style.cssText = `position: absolute; left: 0; top: ${name === 'b' ? 400 : 0}px; width: 900px; height: 400px`;
                target.pz.views[name] = target.markdag.render(host, SOURCE, { animate: false, dragToPan: 'both' }).view;
                target.pz.views[name].setTransform({ x: 0, y: 0, k: 1 });
            },
            { name, SOURCE },
        );
    };
    await drawIn('a', 'markdag.iife.js');
    await drawIn('b', 'markdag.core.iife.js');
    const places = async (): Promise<number[]> => [(await getTransform(page, 'a')).x, (await getTransform(page, 'b')).x];
    // どちらの図でも、何もない所
    const [above, below] = [{ x: 800, y: 350 }, { x: 800, y: 650 }];
    await page.mouse.move(above.x, above.y);
    await page.mouse.down();
    await page.mouse.move(below.x, below.y);
    await page.evaluate(() => (window as unknown as PanZoomWindow).pz.views.a!.setTransform({ x: 0, y: 0, k: 1 }));
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(below.x + 10, below.y);
    const both = await places();
    await page.mouse.up({ button: 'middle' });
    await page.mouse.move(below.x + 20, below.y);
    const lifted = await places();
    await page.mouse.up();
    // Firefox は、主ボタンを押している間の 2 つ目の押下を、先に押した図に届ける
    const moved = browserName === 'firefox' ? [10, 0] : [0, 10];
    expect({ both, lifted }).toEqual({ both: moved, lifted: moved });
    // 押し終えた図は、window に何も残さない
    expect(await page.evaluate(() => Object.getOwnPropertySymbols(window).map(String).filter((name) => name.includes('markdag')))).toEqual([]);
});

// 型のない JavaScript からは、入力欄の値のような文字列の数も渡せる。表示位置は数で持つので、受け取ったアプリの足し算が文字のつなぎ合わせにならない
test('focusNode の倍率に文字列の数を渡しても、getTransform と onTransform の倍率は数になる', async ({ page }) => {
    await openPanZoom(page);
    // 共通の記録は値を丸めるときに数にするので、届いた値をそのまま控える
    const seen = await page.evaluate(() => {
        const view = (window as unknown as PanZoomWindow).pz.views.a!;
        const heard: unknown[] = [];
        view.addHooks({ onTransform: ({ k }) => void heard.push(k) });
        view.focusNode(3, '2' as unknown as number);
        return { heard, now: view.getTransform().k as unknown };
    });
    expect(seen).toEqual({ heard: [2], now: 2 });
});
