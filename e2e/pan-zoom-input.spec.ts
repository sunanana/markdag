// パンとズームの入力の動きの固定。ホイール、ドラッグ、指、アプリの呼び出しで、図がどう動き、何を知らせ、どのイベントを止めるかを、
// ビルドした配布物で確かめる (先に npm run build)。期待値は、パンとズームを自前のコードに置き換える前のバージョンを動かして出た値。
// 使う側が気付かないうちに頼っている動き (押下の既定の動きを止めない、押下を図の外へ届けない、押している間は文字の選択と画像のドラッグを始めない、
// 動かしたあとの click を届けない、指のあとの 500 ms は押下を受けない、上限と下限では始めのホイールを止めない、2 回の押下とタップで拡大しない、
// 指の移動の既定の動きを止めてタップの色を消す、押下は window に 1 つ) も、1 つずつ見る。
// 表示位置は、文字の幅に左右されないよう、決まった表示位置から始めて見る
import { expect, test, type Page } from '@playwright/test';
import { getTransform, openPanZoom, OUTSIDE, panBy, pass, roll, setTransform, spotOf, take, wheel, zoomBy, type Finger, type Note, type PanZoomWindow, type Point, type Spot } from './pan-zoom-probe';
import { requireDist } from './teardown-probe';


test.beforeAll(requireDist);

const HOME = { x: 0, y: 0, k: 1 };
// 線、枠、箱を押すときの表示位置。押す所が図の端にかからないようにする
const SHOWN = { x: 140, y: 120, k: 1 };
// 図の何もない所
const BLANK = { x: 800, y: 350 };

const moves = (notes: Note[]): Note[] => notes.filter((note) => typeof note !== 'string');
const at = (point: Point, dx: number, dy = 0): [number, number] => [point.x + dx, point.y + dy];

async function press(page: Page, point: Point, button: 'left' | 'middle' | 'right' = 'left'): Promise<void> {
    await page.mouse.move(point.x, point.y);
    await take(page);
    await page.mouse.down({ button });
}

// 何もない所から point までドラッグして離し、押した所へ戻してから、アプリが図を動かしたときの、表示位置の知らせ
async function releaseAt(page: Page, point: Point): Promise<Note[]> {
    await press(page, BLANK);
    await page.mouse.move(point.x, point.y);
    await page.mouse.up();
    await pass(page);
    await page.mouse.move(BLANK.x, BLANK.y);
    await panBy(page, 1, 0);
    return moves(await take(page));
}

// ページに届いた例外
function watchErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    return errors;
}

test.describe('ホイール', () => {
    const CASES: Array<[string, Parameters<typeof roll>[2]]> = [
        ['下へ 100px', { deltaY: 100 }],
        ['上へ 100px', { deltaY: -100 }],
        ['下へ 3 行', { deltaY: 3, deltaMode: 1 }],
        ['上へ 1 ページ', { deltaY: -1, deltaMode: 2 }],
        ['ctrl つきで上へ 10px', { deltaY: -10, ctrlKey: true }],
        ['ctrl つきで下へ 1 行', { deltaY: 1, deltaMode: 1, ctrlKey: true }],
        ['横だけ 50px', { deltaY: 0, deltaX: 50 }],
    ];

    test('1 回の量と中心。どれもページのスクロールを止め、図の外へ届かない。倍率の変わらない横だけのホイールは止めない', async ({ page }) => {
        await openPanZoom(page);
        const seen: Record<string, Note[]> = {};
        for (const [name, init] of CASES) {
            await setTransform(page, HOME);
            await take(page);
            await roll(page, { x: 300, y: 200 }, init);
            seen[name] = await take(page);
            await pass(page, 200);
        }
        expect(seen).toEqual({
            '下へ 100px': ['wheel 止 既定止', ['a', 38.834831, 25.889887, 0.870551, true]],
            '上へ 100px': ['wheel 止 既定止', ['a', -44.609506, -29.739671, 1.148698, true]],
            '下へ 3 行': ['wheel 止 既定止', ['a', 29.624861, 19.749907, 0.90125, true]],
            '上へ 1 ページ': ['wheel 止 既定止', ['a', -300, -200, 2, true]],
            'ctrl つきで上へ 10px': ['wheel 止 既定止', ['a', -44.609506, -29.739671, 1.148698, true]],
            'ctrl つきで下へ 1 行': ['wheel 止 既定止', ['a', 87.867966, 58.578644, 0.707107, true]],
            '横だけ 50px': ['wheel'],
        });
    });

    test('本物のホイールでも同じ量で、ページはスクロールしない', async ({ page }) => {
        await openPanZoom(page);
        await page.mouse.move(300, 200);
        await take(page);
        await wheel(page, 100);
        expect(await take(page)).toEqual(['wheel 止 既定止', ['a', 38.834831, 25.889887, 0.870551, true]]);
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => scrollY)).toBe(0);
    });

    test('続けて回す間にカーソルを動かすと、動かした先が中心になる', async ({ page }) => {
        await openPanZoom(page);
        const seen: Note[][] = [];
        for (const [x, y, wait] of [[300, 200, 100], [500, 300, 100], [500, 300, 200], [100, 50, 200]] as const) {
            await roll(page, { x, y }, { deltaY: -100 });
            seen.push(await take(page));
            await pass(page, wait);
        }
        expect(seen).toEqual([
            ['wheel 止 既定止', ['a', -44.609506, -29.739671, 1.148698, true]],
            ['wheel 止 既定止', ['a', -125.592044, -78.771418, 1.319508, true]],
            ['wheel 止 既定止', ['a', -218.616552, -135.094104, 1.515717, true]],
            ['wheel 止 既定止', ['a', -265.994309, -162.617293, 1.741101, true]],
        ]);
    });

    // 限りの名前、始めの倍率、ホイールの量、始めのスクロールの位置、限りに着いたときの知らせ
    const LIMITS: Array<[string, number, number, number, Note]> = [
        ['下限', 0.052, 100, 0, ['a', 21.153846, 26.923077, 0.05, true]],
        ['上限', 7.8, -100, 60, ['a', 2.564103, 13.846154, 8, true]],
    ];
    for (const [name, near, deltaY, from, reached] of LIMITS) {
        test(`${name}で回し始めると止めずにページをスクロールさせ、${name}に着くまで続けて回した間は止める`, async ({ page }) => {
            await openPanZoom(page);
            await page.evaluate((from) => scrollTo(0, from), from);
            const scrolled = (): Promise<number> => page.evaluate(() => scrollY);
            await page.mouse.move(300, 200);
            await setTransform(page, { x: 10, y: 20, k: near });
            await take(page);
            const seen: Note[][] = [];
            await wheel(page, deltaY);
            seen.push(await take(page));
            await pass(page, 100);
            await wheel(page, deltaY);
            seen.push(await take(page));
            await page.waitForTimeout(300);
            expect(await scrolled()).toBe(from);
            await pass(page, 200);
            await wheel(page, deltaY);
            seen.push(await take(page));
            await expect.poll(scrolled).not.toBe(from);
            expect(seen).toEqual([['wheel 止 既定止', reached], ['wheel 止 既定止', reached], ['wheel']]);
        });
    }
});

test('同じ所で続けて回すホイールは、始めに押さえた図の点のまま動く (最後の桁まで)', async ({ page }) => {
    await openPanZoom(page);
    const seen = await page.evaluate(() => {
        const { pz } = window as unknown as PanZoomWindow;
        pz.views.a!.setTransform({ x: 12.3, y: -45.6, k: 0.7 });
        // 毎回取り直すと、2 歩目から最後の桁が変わる量
        return [-100, -100, 100, 100, 100, -100].map((deltaY) => {
            pz.fire('a', new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: 311, clientY: 207, deltaY }));
            const { x, y, k } = pz.views.a!.getTransform();
            return [x, y, k];
        });
    });
    expect(seen).toEqual([
        [-32.11619863761439, -83.16120447225109, 0.8040888484979245],
        [-83.13701294786352, -126.30769826123316, 0.923655537541026],
        [-32.11619863761439, -83.16120447225109, 0.8040888484979245],
        [12.300000000000011, -45.599999999999994, 0.7],
        [50.966546743447736, -12.901072288600972, 0.6093853943072869],
        [12.299999999999955, -45.60000000000005, 0.7000000000000001],
    ]);
});

test.describe('ドラッグ', () => {
    test('動かした分だけ図が動き、mousemove のたびに 1 回知らせる。動かさなければ知らせない', async ({ page }) => {
        await openPanZoom(page);
        const seen: Record<string, Note[]> = {};
        for (const [name, steps] of [['0px', []], ['1px', [1]], ['4px', [4]], ['5px', [5]], ['3px ずつ 3 回', [3, 6, 9]]] as const) {
            await setTransform(page, HOME);
            await press(page, BLANK);
            for (const step of steps) await page.mouse.move(BLANK.x + step, BLANK.y - step);
            await page.mouse.up();
            await pass(page);
            seen[name] = moves(await take(page));
        }
        expect(seen).toEqual({
            '0px': [],
            '1px': [['a', 1, -1, 1, true]],
            '4px': [['a', 4, -4, 1, true]],
            '5px': [['a', 5, -5, 1, true]],
            '3px ずつ 3 回': [['a', 3, -3, 1, true], ['a', 6, -6, 1, true], ['a', 9, -9, 1, true]],
        });
    });

    test('動かさずに mousemove だけが届いても、同じ値を知らせる', async ({ page }) => {
        await openPanZoom(page);
        const notes = await page.evaluate(({ x, y }) => {
            const { pz } = window as unknown as PanZoomWindow;
            const send = (type: string, target: EventTarget): void => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y }));
            send('mousedown', pz.area('a'));
            send('mousemove', document.body);
            send('mouseup', document.body);
            return pz.take();
        }, BLANK);
        expect(notes).toEqual(['mousedown 止', 'mousemove 止 既定止', ['a', 0, 0, 1, true], 'mouseup 止 既定止']);
    });

    // 動かさない、5px 動かす、5px 動かして戻る
    const PATHS: Array<[string, number[]]> = [
        ['動かさない', []],
        ['5px 動かす', [5]],
        ['5px 動かして戻る', [5, 0]],
    ];
    // パンになる押下で動かしたとき。click はどこにも届かない
    const PANNED: Record<string, Note[]> = {
        '5px 動かす': ['mousedown 止', 'mousemove 止 既定止', ['a', 145, 120, 1, true], 'mouseup 止 既定止', 'click 止 既定止'],
        '5px 動かして戻る': ['mousedown 止', 'mousemove 止 既定止', ['a', 145, 120, 1, true], 'mousemove 止 既定止', ['a', 140, 120, 1, true], 'mouseup 止 既定止', 'click 止 既定止'],
    };
    const PRESSED: Note[] = ['mousedown 止', 'mouseup 止 既定止', 'click'];
    // 箱の中の文字の押下は、文字の要素が止めるので図の外へ届かない。移動、離す、click はそのまま届く
    const ON_TEXT: Record<string, Note[]> = {
        動かさない: ['mousedown 止', 'mouseup', 'click'],
        '5px 動かす': ['mousedown 止', 'mousemove', 'mouseup', 'click'],
        '5px 動かして戻る': ['mousedown 止', 'mousemove', 'mousemove', 'mouseup', 'click'],
    };
    const IN_VIEW: Array<[Spot, Record<string, Note[]>]> = [
        ['何もない所', { 動かさない: [...PRESSED, 'a 何もない所のクリック'], ...PANNED }],
        ['線', { 動かさない: [...PRESSED, 'a 線の選択 あり', 'a 線のクリック'], ...PANNED }],
        ['枠', { 動かさない: [...PRESSED, 'a 枠の選択 g', 'a 枠のクリック g'], ...PANNED }],
        ['余白', { 動かさない: PRESSED, ...PANNED }],
        ['文字', ON_TEXT],
    ];
    const WITH_HAND: Array<[Spot, Record<string, Note[]>]> = [
        ['何もない所', { 動かさない: [...PRESSED, 'a 何もない所のクリック'], ...PANNED }],
        ['線', { 動かさない: [...PRESSED, 'a 線の選択 あり', 'a 選択 edge', 'a 線のクリック'], ...PANNED }],
        ['枠', { 動かさない: [...PRESSED, 'a 枠のクリック g'], ...PANNED }],
        [
            '余白',
            {
                動かさない: ['a 選択 nodes', 'mousedown', 'mouseup', 'click'],
                '5px 動かす': ['mousedown', 'mousemove', 'mouseup', 'click'],
                '5px 動かして戻る': ['mousedown', 'mousemove', 'mousemove', 'mouseup', 'click'],
            },
        ],
        ['文字', { ...ON_TEXT, 動かさない: ['a 選択 nodes', 'mousedown 止', 'mouseup', 'click'] }],
    ];

    for (const [spot, wanted] of IN_VIEW) {
        test(`閲覧の図の${spot}を押す: 動かしたら click はどこにも届かず、選択も変わらない (文字の上はパンにならず、click は届く)`, async ({ page }) => {
            await openPanZoom(page, [{ transform: SHOWN }]);
            const seen: Record<string, Note[]> = {};
            for (const [name, steps] of PATHS) {
                await setTransform(page, SHOWN);
                const point = await spotOf(page, spot);
                await press(page, point);
                for (const step of steps) await page.mouse.move(point.x + step, point.y);
                await page.mouse.up();
                await pass(page);
                seen[name] = await take(page);
            }
            expect(seen).toEqual(wanted);
        });
    }

    for (const [spot, wanted] of WITH_HAND) {
        test(`GUI 編集の手のひらツールで${spot}を押す: 箱の中はパンにならない`, async ({ page }) => {
            await openPanZoom(page, [{ edit: true, transform: SHOWN }]);
            await page.keyboard.press('h');
            await page.locator('#a .mdag-editor-tool[data-tool="hand"]').click();
            await expect(page.locator('#a')).toHaveAttribute('data-editor-tool', 'hand');
            const seen: Record<string, Note[]> = {};
            for (const [name, steps] of PATHS) {
                await setTransform(page, SHOWN);
                const point = await spotOf(page, spot);
                await press(page, point);
                for (const step of steps) await page.mouse.move(point.x + step, point.y);
                await page.mouse.up();
                await pass(page, 1000);
                seen[name] = await take(page);
            }
            expect(seen).toEqual(wanted);
        });
    }

    test('離したあとの次のクリックは、ふつうに届く', async ({ page }) => {
        await openPanZoom(page);
        await press(page, BLANK);
        await page.mouse.move(...at(BLANK, 20));
        await page.mouse.up();
        await pass(page, 1);
        await take(page);
        await page.mouse.down();
        await page.mouse.up();
        expect(await take(page)).toEqual(['mousedown 止', 'mouseup 止 既定止', 'click', 'a 何もない所のクリック']);
    });

    test('パンになるボタン: dragToPan に従い、ctrl つきの押下と右ボタンはパンにならない。文字の上からの中ボタンはパンになる', async ({ page }) => {
        await openPanZoom(page, [{ transform: SHOWN }]);
        const text = await spotOf(page, '文字');
        const seen: Record<string, boolean> = {};
        for (const dragToPan of ['primary', 'middle', 'both'] as const) {
            await page.evaluate((dragToPan) => (window as unknown as PanZoomWindow).pz.views.a!.setOptions({ dragToPan }), dragToPan);
            for (const [name, point, button, key] of [
                ['主ボタン', BLANK, 'left', null],
                ['中ボタン', BLANK, 'middle', null],
                ['右ボタン', BLANK, 'right', null],
                ['ctrl つきの主ボタン', BLANK, 'left', 'Control'],
                ['文字の上の中ボタン', text, 'middle', null],
            ] as const) {
                await setTransform(page, SHOWN);
                if (key) await page.keyboard.down(key);
                await press(page, point, button);
                await page.mouse.move(...at(point, 10));
                await page.mouse.up({ button });
                if (key) await page.keyboard.up(key);
                await pass(page);
                const moved = moves(await take(page));
                expect(moved.length === 0 || JSON.stringify(moved) === JSON.stringify([['a', 150, 120, 1, true]]), `${dragToPan} ${name}: ${JSON.stringify(moved)}`).toBe(true);
                seen[`${dragToPan} ${name}`] = moved.length > 0;
            }
        }
        expect(seen).toEqual({
            'primary 主ボタン': true,
            'primary 中ボタン': false,
            'primary 右ボタン': false,
            'primary ctrl つきの主ボタン': false,
            'primary 文字の上の中ボタン': false,
            'middle 主ボタン': false,
            'middle 中ボタン': true,
            'middle 右ボタン': false,
            'middle ctrl つきの主ボタン': false,
            'middle 文字の上の中ボタン': true,
            'both 主ボタン': true,
            'both 中ボタン': true,
            'both 右ボタン': false,
            'both ctrl つきの主ボタン': false,
            'both 文字の上の中ボタン': true,
        });
    });

    test('図の外の文字の上まで動かして離しても、そこまで図が動いて終わる。離したあとの移動では動かない', async ({ page }) => {
        await openPanZoom(page);
        expect(await releaseAt(page, OUTSIDE.text)).toEqual([['a', 140, -280, 1, true], ['a', 141, -280, 1, false]]);
    });

    // iframe の中で離したことがページに届くかは、ブラウザで違う (届かなければ、ドラッグは続いたままになる)
    test('iframe の上まで動かして離す: そこまで図が動く。離したことがページに届かないブラウザでは、ドラッグが続く', async ({ page, browserName }) => {
        await openPanZoom(page);
        const seen = await releaseAt(page, OUTSIDE.frame);
        if (browserName === 'firefox') expect(seen).toEqual([['a', 250, -100, 1, true], ['a', 251, -100, 1, false]]);
        else expect(seen).toEqual([['a', 250, -100, 1, true], ['a', 0, 0, 1, true], ['a', 1, 0, 1, true]]);
    });

    test('押している間は文字の選択と画像・リンクのドラッグが始まらず、離せば元に戻る', async ({ page }) => {
        await openPanZoom(page, [{}], { also: ['dragstart', 'selectstart'] });
        const selected = (): Promise<string> => page.evaluate(() => getSelection()?.toString() ?? '');
        const begin = (): Promise<boolean[]> =>
            page.evaluate(() => ['selectstart', 'dragstart'].map((type) => document.getElementById('text')!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))));
        await press(page, BLANK);
        await page.mouse.move(...at(BLANK, 10));
        await take(page);
        // どちらも図の外の文字の上で起こしたもの
        expect(await begin()).toEqual([false, false]);
        expect(await take(page)).toEqual(['selectstart 止 既定止', 'dragstart 止 既定止']);
        await page.mouse.move(OUTSIDE.text.x + 200, OUTSIDE.text.y);
        expect(await selected()).toBe('');
        await page.mouse.up();
        await pass(page);
        await take(page);
        expect(await begin()).toEqual([true, true]);
        expect(await take(page)).toEqual(['selectstart', 'dragstart']);
        // 図の外から始めたドラッグでは、同じ所の文字が選べる
        await page.mouse.move(OUTSIDE.text.x, OUTSIDE.text.y);
        await page.mouse.down();
        await page.mouse.move(OUTSIDE.text.x + 200, OUTSIDE.text.y);
        await page.mouse.up();
        expect((await selected()).length).toBeGreaterThan(3);
    });

    for (const spot of ['リンク', '絵'] as const) {
        test(`箱の中の${spot}の主ボタンのドラッグは、パンにせずブラウザに任せる。中ボタンでパンする設定なら、中ボタンのドラッグはパンになる`, async ({ page, browserName }) => {
            await openPanZoom(page, [{ transform: SHOWN, options: { dragToPan: 'both' } }], { also: ['dragstart'] });
            const point = await spotOf(page, spot);
            await press(page, point, 'middle');
            await page.mouse.move(...at(point, 10));
            await page.mouse.up({ button: 'middle' });
            await pass(page);
            const middle = await take(page);
            await setTransform(page, SHOWN);
            await press(page, point);
            await page.mouse.move(...at(point, 10));
            await page.mouse.move(...at(point, 20));
            const primary = await take(page);
            await page.mouse.up();
            expect(moves(middle)).toEqual([['a', 150, 120, 1, true]]);
            expect(moves(primary)).toEqual([]);
            // 押下は図の外へ届けず、ブラウザのドラッグが始まるのは止めない (WebKit は、この動かし方ではリンクのドラッグを始めない)
            expect(primary[0]).toBe('mousedown 止');
            expect(primary.filter((note) => String(note).startsWith('dragstart'))).toEqual(browserName === 'webkit' && spot === 'リンク' ? [] : ['dragstart']);
        });
    }

    test('図を押すと、外の入力欄のフォーカスが外れる (押下の既定の動きを止めない)', async ({ page }) => {
        await openPanZoom(page);
        await page.locator('#field').focus();
        await press(page, BLANK);
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        expect(await take(page)).toEqual(['mousedown 止']);
        await page.mouse.up();
    });

    test('続けて 2 回押しても拡大しない。押下は図の外へ届かず、クリックは届く', async ({ page }) => {
        await openPanZoom(page);
        await page.mouse.move(BLANK.x, BLANK.y);
        await take(page);
        await page.mouse.dblclick(BLANK.x, BLANK.y);
        await pass(page, 500);
        expect((await take(page)).filter((note) => !String(note).startsWith('mousemove'))).toEqual(['mousedown 止', 'mouseup 止 既定止', 'click', 'a 何もない所のクリック', 'mousedown 止', 'mouseup 止 既定止', 'click', 'a 何もない所のクリック', 'dblclick']);
        expect(await getTransform(page)).toEqual(HOME);
    });
});

test.describe('入力とアプリの呼び出しの組み合わせ', () => {
    test('ドラッグの途中のホイール: カーソルの下を中心に拡大し、続きのドラッグは飛ばない', async ({ page }) => {
        await openPanZoom(page);
        await press(page, BLANK);
        await page.mouse.move(...at(BLANK, 10));
        await roll(page, { x: BLANK.x + 10, y: BLANK.y }, { deltaY: -100 });
        await page.mouse.move(...at(BLANK, 20));
        await pass(page, 200);
        await page.mouse.move(...at(BLANK, 30));
        await page.mouse.up();
        expect(moves(await take(page))).toEqual([
            ['a', 10, 0, 1, true],
            ['a', -108.958684, -52.044424, 1.148698, true],
            ['a', -98.958684, -52.044424, 1.148698, true],
            ['a', -88.958684, -52.044424, 1.148698, true],
        ]);
    });

    test('ドラッグの途中にアプリが図を動かすと、続きのドラッグはその続きから動く', async ({ page }) => {
        await openPanZoom(page);
        const seen: Record<string, Note[]> = {};
        const CALLS: Record<string, () => Promise<void>> = {
            panBy: () => panBy(page, 100, 0),
            zoomBy: () => zoomBy(page, 2, { x: 100, y: 100 }),
            setTransform: () => setTransform(page, { x: -50, y: 40, k: 0.5 }),
        };
        for (const [name, call] of Object.entries(CALLS)) {
            for (const first of [10, 0]) {
                await setTransform(page, HOME);
                await press(page, BLANK);
                if (first > 0) await page.mouse.move(...at(BLANK, first));
                await call();
                await page.mouse.move(...at(BLANK, first + 1));
                await page.mouse.up();
                await pass(page);
                await panBy(page, 1, 0);
                seen[`${name} (先に ${first}px)`] = moves(await take(page));
            }
        }
        expect(seen).toEqual({
            'panBy (先に 10px)': [['a', 10, 0, 1, true], ['a', 110, 0, 1, true], ['a', 111, 0, 1, true], ['a', 112, 0, 1, false]],
            'panBy (先に 0px)': [['a', 100, 0, 1, true], ['a', 101, 0, 1, true], ['a', 102, 0, 1, false]],
            'zoomBy (先に 10px)': [['a', 10, 0, 1, true], ['a', -80, -100, 2, true], ['a', -79, -100, 2, true], ['a', -78, -100, 2, false]],
            'zoomBy (先に 0px)': [['a', -100, -100, 2, true], ['a', -99, -100, 2, true], ['a', -98, -100, 2, false]],
            'setTransform (先に 10px)': [['a', 10, 0, 1, true], ['a', -50, 40, 0.5, true], ['a', -49, 40, 0.5, true], ['a', -48, 40, 0.5, false]],
            'setTransform (先に 0px)': [['a', -50, 40, 0.5, true], ['a', -49, 40, 0.5, true], ['a', -48, 40, 0.5, false]],
        });
    });

    test('ホイールのあと 150 ms までのアプリの呼び出しは、見る人の操作として届く', async ({ page }) => {
        await openPanZoom(page);
        const seen: Record<string, Note[]> = {};
        for (const wait of [0, 149, 150]) {
            await setTransform(page, HOME);
            await roll(page, { x: 300, y: 200 }, { deltaY: 100 });
            await pass(page, wait);
            await take(page);
            await panBy(page, 5, 0);
            seen[`${wait} ms`] = await take(page);
            await pass(page, 200);
        }
        expect(seen).toEqual({
            '0 ms': [['a', 43.834831, 25.889887, 0.870551, true]],
            '149 ms': [['a', 43.834831, 25.889887, 0.870551, true]],
            '150 ms': [['a', 43.834831, 25.889887, 0.870551, false]],
        });
    });

    test('ホイールのあとすぐ押したドラッグ: 待ちが切れたあとのアプリの呼び出しは見る人の操作にならず、次の移動で元の続きに戻る', async ({ page }) => {
        await openPanZoom(page);
        await page.mouse.move(BLANK.x, BLANK.y);
        await take(page);
        await roll(page, BLANK, { deltaY: 100 });
        await pass(page, 50);
        await page.mouse.down();
        await page.mouse.move(...at(BLANK, 10));
        await pass(page, 150);
        await panBy(page, 100, 0);
        await page.mouse.move(...at(BLANK, 11));
        await page.mouse.up();
        await pass(page);
        await panBy(page, 1, 0);
        expect(moves(await take(page))).toEqual([
            ['a', 103.559549, 45.307303, 0.870551, true],
            ['a', 113.559549, 45.307303, 0.870551, true],
            ['a', 213.559549, 45.307303, 0.870551, false],
            ['a', 114.559549, 45.307303, 0.870551, true],
            ['a', 115.559549, 45.307303, 0.870551, false],
        ]);
    });

    for (const [dragToPan, second] of [
        ['primary', 'right'],
        ['both', 'middle'],
    ] as const) {
        test(`主ボタンを押したまま別のボタン (${second}) を押して離すと、そこで終わる (dragToPan: ${dragToPan})`, async ({ page }) => {
            await openPanZoom(page, [{ options: { dragToPan } }]);
            await press(page, BLANK);
            await page.mouse.move(...at(BLANK, 10));
            await page.mouse.down({ button: second });
            await page.mouse.move(...at(BLANK, 20));
            await page.mouse.up({ button: second });
            await page.mouse.move(...at(BLANK, 30));
            await page.mouse.up();
            await pass(page);
            await panBy(page, 1, 0);
            expect(moves(await take(page))).toEqual([['a', 10, 0, 1, true], ['a', 20, 0, 1, true], ['a', 21, 0, 1, false]]);
        });
    }

    test('2 つの図を違うボタンで同時に押すと、動くのは 1 つだけになる', async ({ page, browserName }) => {
        await openPanZoom(page, [{ name: 'a', options: { dragToPan: 'both' } }, { name: 'b', options: { dragToPan: 'both' } }]);
        const below = { x: BLANK.x, y: 650 };
        const seen: Record<string, Note[]> = {};
        await press(page, BLANK);
        await page.mouse.move(below.x, below.y);
        await page.mouse.down({ button: 'middle' });
        await take(page);
        await page.mouse.move(...at(below, 10));
        seen['中ボタンも押して 10px'] = moves(await take(page));
        await page.mouse.up({ button: 'middle' });
        await page.mouse.move(...at(below, 20));
        seen['中ボタンを離して 10px'] = moves(await take(page));
        await page.mouse.up();
        await pass(page);
        await panBy(page, 1, 0, 'a');
        await panBy(page, 1, 0, 'b');
        seen['両方離したあとのアプリの呼び出し'] = moves(await take(page));
        // Firefox は、主ボタンを押している間の 2 つ目の押下を、先に押した図に届ける
        expect(seen).toEqual(
            browserName === 'firefox'
                ? { '中ボタンも押して 10px': [['a', 10, 300, 1, true]], '中ボタンを離して 10px': [], '両方離したあとのアプリの呼び出し': [['a', 11, 300, 1, false], ['b', 1, 0, 1, false]] }
                : { '中ボタンも押して 10px': [['b', 10, 0, 1, true]], '中ボタンを離して 10px': [], '両方離したあとのアプリの呼び出し': [['a', 1, 300, 1, true], ['b', 11, 0, 1, false]] },
        );
    });

    test('知らせの中で例外が出たあと: アプリの呼び出しの例外は呼び出し元へ届き、ドラッグは続き、離したあとの click は止まる', async ({ page }) => {
        const errors = watchErrors(page);
        await openPanZoom(page);
        const fail = (on: boolean): Promise<void> =>
            page.evaluate((on) => {
                (window as unknown as PanZoomWindow).pz.onMoved = on
                    ? () => {
                          throw new Error('アプリの例外');
                      }
                    : null;
            }, on);
        const seen: Record<string, Note[]> = {};

        // 押していないときのアプリの呼び出し
        await fail(true);
        const thrown = await page.evaluate(() => {
            try {
                (window as unknown as PanZoomWindow).pz.views.a!.panBy(1, 0);
                return null;
            } catch (error) {
                return String(error);
            }
        });
        await fail(false);
        await panBy(page, 1, 0);
        seen['アプリの呼び出しのあと'] = await take(page);
        expect(thrown).toBe('Error: アプリの例外');

        // ドラッグの移動
        await setTransform(page, HOME);
        await press(page, BLANK);
        await fail(true);
        await page.mouse.move(...at(BLANK, 10));
        await fail(false);
        await page.mouse.move(...at(BLANK, 20));
        await page.mouse.up();
        await pass(page);
        await panBy(page, 1, 0);
        seen['ドラッグの移動のあと'] = await take(page);
        expect(errors.splice(0).length).toBe(1);

        // 押している間のアプリの呼び出し
        await setTransform(page, HOME);
        await press(page, BLANK);
        await fail(true);
        await page.evaluate(() => {
            try {
                (window as unknown as PanZoomWindow).pz.views.a!.panBy(1, 0);
            } catch {
                // 呼び出し元に届くことは上で見た
            }
        });
        await fail(false);
        await page.mouse.up();
        await pass(page);
        await panBy(page, 1, 0);
        seen['押している間のアプリの呼び出しのあと'] = await take(page);

        // 次に押して離すと、元に戻る
        await page.mouse.down();
        await page.mouse.up();
        await pass(page);
        await take(page);
        await panBy(page, 1, 0);
        seen['次に押して離したあと'] = await take(page);
        expect(seen).toEqual({
            'アプリの呼び出しのあと': [['a', 1, 0, 1, false], ['a', 2, 0, 1, false]],
            'ドラッグの移動のあと': [
                'mousedown 止',
                'mousemove 止 既定止',
                ['a', 10, 0, 1, true],
                'mousemove 止 既定止',
                ['a', 20, 0, 1, true],
                'mouseup 止 既定止',
                'click 止 既定止',
                ['a', 21, 0, 1, false],
            ],
            '押している間のアプリの呼び出しのあと': ['mousedown 止', ['a', 1, 0, 1, true], 'mouseup 止 既定止', 'click', 'a 何もない所のクリック', ['a', 2, 0, 1, true]],
            '次に押して離したあと': [['a', 3, 0, 1, false]],
        });
        expect(errors).toEqual([]);
    });
});

test('知らせの中の例外で終わらなかったアプリの呼び出しのあと: 上限で受けないホイールも、見る人の操作にする', async ({ page }) => {
    await openPanZoom(page);
    await page.evaluate(() => {
        const { pz } = window as unknown as PanZoomWindow;
        pz.onMoved = () => {
            pz.onMoved = null;
            throw new Error('アプリの例外');
        };
        try {
            pz.views.a!.setTransform({ x: 0, y: 0, k: 8 });
        } catch {
            // 呼び出し元に届くことは上で見た
        }
    });
    await panBy(page, 1, 0);
    await roll(page, BLANK, { deltaY: -100 });
    await panBy(page, 1, 0);
    expect(await take(page)).toEqual([['a', 0, 0, 8, false], ['a', 1, 0, 8, false], 'wheel', ['a', 2, 0, 8, true]]);
});

test.describe('指', () => {
    test.use({ hasTouch: true });

    const P: Finger = [1, 600, 300];
    const Q: Finger = [2, 700, 300];
    const moved = ([id, x, y]: Finger, dx: number, dy = 0): Finger => [id, x + dx, y + dy];
    // 指の列の 1 歩: イベントの種類、触れている指、変わった指
    type Step = [type: string, touches: Finger[], changed: Finger[]];
    // 列の名前、列、歩ごとの記録 (最後は、列のあとのアプリの呼び出し)
    const SEQUENCES: Array<{ name: string; steps: Step[]; wanted: Note[][] }> = [
        {
            name: '1 本',
            steps: [
                ['touchstart', [P], [P]],
                ['touchmove', [moved(P, 20, 5)], [moved(P, 20, 5)]],
                ['touchend', [], [moved(P, 20, 5)]],
            ],
            wanted: [['touchstart 止'], ['touchmove 止 既定止', ['a', 20, 5, 1, true]], ['touchend 止'], [['a', 21, 5, 1, false]]],
        },
        {
            name: '2 本を同時',
            steps: [
                ['touchstart', [P, Q], [P, Q]],
                ['touchmove', [moved(P, -20), moved(Q, 20)], [moved(P, -20), moved(Q, 20)]],
                ['touchend', [], [moved(P, -20), moved(Q, 20)]],
            ],
            wanted: [['touchstart 止'], ['touchmove 止 既定止', ['a', -260, -120, 1.4, true]], ['touchend 止'], [['a', -259, -120, 1.4, false]]],
        },
        {
            name: '1 本ずつ置いて 1 本ずつ離す',
            steps: [
                ['touchstart', [P], [P]],
                ['touchstart', [P, Q], [Q]],
                ['touchmove', [moved(P, -20), moved(Q, 20)], [moved(P, -20), moved(Q, 20)]],
                ['touchend', [moved(Q, 20)], [moved(P, -20)]],
                ['touchmove', [moved(Q, 30)], [moved(Q, 30)]],
                ['touchend', [], [moved(Q, 30)]],
            ],
            wanted: [
                ['touchstart 止'],
                ['touchstart 止'],
                ['touchmove 止 既定止', ['a', -260, -120, 1.4, true]],
                ['touchend 止'],
                ['touchmove 止 既定止', ['a', -250, -120, 1.4, true]],
                ['touchend 止'],
                [['a', -249, -120, 1.4, false]],
            ],
        },
        {
            name: '3 本目は見ない',
            steps: [
                ['touchstart', [P, Q], [P, Q]],
                ['touchstart', [P, Q, [3, 650, 350]], [[3, 650, 350]]],
                ['touchmove', [P, Q, [3, 500, 350]], [[3, 500, 350]]],
                ['touchmove', [P, moved(Q, 10), [3, 500, 350]], [moved(Q, 10)]],
                ['touchend', [], [P, moved(Q, 10), [3, 500, 350]]],
            ],
            wanted: [['touchstart 止'], ['touchstart 止'], ['touchmove 止 既定止', ['a', 0, 0, 1, true]], ['touchmove 止 既定止', ['a', -60, -30, 1.1, true]], ['touchend 止'], [['a', -59, -30, 1.1, false]]],
        },
        {
            name: '図の外の指も数える',
            steps: [
                ['touchstart', [[9, 1000, 300], P], [P]],
                ['touchmove', [[9, 1000, 300], moved(P, 20)], [moved(P, 20)]],
                ['touchend', [[9, 1000, 300]], [moved(P, 20)]],
                ['touchend', [], [[9, 1000, 300]]],
            ],
            wanted: [['touchstart 止'], ['touchmove 止 既定止', ['a', 50, 15, 0.95, true]], ['touchend 止'], ['touchend 止'], [['a', 51, 15, 0.95, false]]],
        },
        {
            // 終わったあとの touchmove は、受けず、止めもしない
            name: 'touchcancel',
            steps: [
                ['touchstart', [P], [P]],
                ['touchmove', [moved(P, 10)], [moved(P, 10)]],
                ['touchcancel', [], [moved(P, 10)]],
                ['touchmove', [moved(P, 20)], [moved(P, 20)]],
            ],
            wanted: [['touchstart 止'], ['touchmove 止 既定止', ['a', 10, 0, 1, true]], ['touchcancel 止'], ['touchmove'], [['a', 11, 0, 1, false]]],
        },
    ];

    async function openTouch(page: Page, edit = false): Promise<void> {
        await openPanZoom(page, [{ edit, transform: edit ? SHOWN : HOME }]);
    }

    for (const { name, steps, wanted } of SEQUENCES) {
        test(`合成の指の列: ${name}`, async ({ page }) => {
            await openTouch(page);
            const seen: Note[][] = [];
            for (const [type, touches, changed] of steps) {
                await page.evaluate(([type, touches, changed]) => (window as unknown as PanZoomWindow).pz.touch('a', type, touches, changed), [type, touches, changed] as const);
                seen.push(await take(page));
            }
            await panBy(page, 1, 0);
            seen.push(await take(page));
            await pass(page, 1000);
            expect(seen).toEqual(wanted);
        });
    }

    test('指で動かす途中にアプリが図を動かすと、続きはその続きから動く', async ({ page }) => {
        await openTouch(page);
        const step = ([type, touches, changed]: Step): Promise<boolean> => page.evaluate(([type, touches, changed]) => (window as unknown as PanZoomWindow).pz.touch('a', type, touches, changed), [type, touches, changed] as const);
        await step(['touchstart', [P], [P]]);
        await step(['touchmove', [moved(P, 10)], [moved(P, 10)]]);
        await panBy(page, 100, 0);
        await step(['touchmove', [moved(P, 11)], [moved(P, 11)]]);
        await step(['touchend', [], [moved(P, 11)]]);
        await panBy(page, 1, 0);
        expect(moves(await take(page))).toEqual([['a', 10, 0, 1, true], ['a', 110, 0, 1, true], ['a', 111, 0, 1, true], ['a', 112, 0, 1, false]]);
    });

    const touch = (page: Page, type: string, touches: Finger[], changed: Finger[]): Promise<boolean> =>
        page.evaluate(([type, touches, changed]) => (window as unknown as PanZoomWindow).pz.touch('a', type, touches, changed), [type, touches, changed] as const);

    test('2 本の指を回してから 1 本を離すと、残りの指は、離したときに下にあった図の点から動かす', async ({ page }) => {
        await openTouch(page);
        const [p, q]: Finger[] = [[1, 310, 340], [2, 390, 260]];
        await touch(page, 'touchstart', [[1, 300, 300], [2, 400, 300]], [[1, 300, 300], [2, 400, 300]]);
        await touch(page, 'touchmove', [p!, q!], [p!, q!]);
        await touch(page, 'touchend', [p!], [q!]);
        await touch(page, 'touchmove', [moved(p!, 1)], [moved(p!, 1)]);
        expect(moves(await take(page))).toEqual([['a', -45.979797, -39.411255, 1.131371, true], ['a', -44.979797, -39.411255, 1.131371, true]]);
    });

    test('ホイールのすぐあとに置いた指は、ホイールとは別の操作になる: ホイールの待ちが切れると、指の移動は受けず、止めもしない', async ({ page }) => {
        await openTouch(page);
        await roll(page, { x: 600, y: 200 }, { deltaY: -100 });
        await touch(page, 'touchstart', [P], [P]);
        await touch(page, 'touchmove', [moved(P, 10)], [moved(P, 10)]);
        await pass(page, 200);
        await touch(page, 'touchmove', [moved(P, 30)], [moved(P, 30)]);
        expect(await take(page)).toEqual([
            'wheel 止 既定止',
            ['a', -89.219013, -29.739671, 1.148698, true],
            'touchstart 止',
            'touchmove 止 既定止',
            ['a', -79.219013, -29.739671, 1.148698, true],
            'touchmove',
        ]);
    });

    test('指を置いたままホイールを回し、指で動かしてから、同じ所でもう 1 度回す: カーソルの下の場所は動かない', async ({ page }) => {
        await openTouch(page);
        const wheelAt = { x: 600, y: 200 };
        const F: Finger = [1, 300, 340];
        await touch(page, 'touchstart', [F], [F]);
        await roll(page, wheelAt, { deltaY: -100 });
        await touch(page, 'touchmove', [moved(F, 40)], [moved(F, 40)]);
        await roll(page, wheelAt, { deltaY: -100 });
        expect(moves(await take(page))).toEqual([
            ['a', -89.219013, -29.739671, 1.148698, true],
            ['a', -49.219013, -29.739671, 1.148698, true],
            ['a', -145.756812, -63.901582, 1.319508, true],
        ]);
    });

    test('続けて 2 回指を離すと、マウスの押下を受けないのは、あとに離してから 500 ms の間', async ({ page }) => {
        await openTouch(page);
        const seen: Record<string, Note[]> = {};
        for (const wait of [300, 499, 500]) {
            await setTransform(page, HOME);
            for (const rest of [300, wait]) {
                await touch(page, 'touchstart', [P], [P]);
                await touch(page, 'touchend', [], [P]);
                await pass(page, rest);
            }
            await press(page, BLANK);
            await page.mouse.move(...at(BLANK, 10));
            await page.mouse.up();
            seen[`${wait} ms`] = (await take(page)).filter((note) => String(note).startsWith('mousedown') || typeof note !== 'string');
            await pass(page, 1000);
        }
        expect(seen).toEqual({ '300 ms': ['mousedown'], '499 ms': ['mousedown'], '500 ms': ['mousedown 止', ['a', 10, 0, 1, true]] });
    });

    test('指を離してから 500 ms の間は、マウスの押下を受けない', async ({ page }) => {
        await openTouch(page);
        const seen: Record<string, Note[]> = {};
        for (const wait of [0, 499, 500]) {
            await setTransform(page, HOME);
            await page.evaluate((P) => {
                const { pz } = window as unknown as PanZoomWindow;
                pz.touch('a', 'touchstart', [P], [P]);
                pz.touch('a', 'touchend', [], [P]);
            }, P);
            await pass(page, wait);
            await press(page, BLANK);
            await page.mouse.move(...at(BLANK, 10));
            await page.mouse.up();
            seen[`${wait} ms`] = (await take(page)).filter((note) => String(note).startsWith('mousedown') || typeof note !== 'string');
            await pass(page, 1000);
        }
        expect(seen).toEqual({ '0 ms': ['mousedown'], '499 ms': ['mousedown'], '500 ms': ['mousedown 止', ['a', 10, 0, 1, true]] });
    });

    test('短い間に 2 回タップしても拡大しない', async ({ page }) => {
        await openTouch(page);
        await page.touchscreen.tap(BLANK.x, BLANK.y);
        await pass(page, 100);
        await page.touchscreen.tap(BLANK.x, BLANK.y);
        await pass(page, 1000);
        expect(moves(await take(page))).toEqual([]);
        expect(await getTransform(page)).toEqual(HOME);
    });

    test('GUI 編集の箱の上の指は受けず、指の移動も止めない。タップの色は図の領域の style で消す', async ({ page, browserName }) => {
        await openTouch(page, true);
        const seen = await page.evaluate(() => {
            const { pz } = window as unknown as PanZoomWindow;
            const { x, y } = pz.spot('a', '余白');
            const box = document.elementFromPoint(x, y)!;
            const send = (type: string): boolean => box.dispatchEvent(pz.touchEvent(box, type, type === 'touchend' ? [] : [[1, x, y]], [[1, x, y]]));
            return { left: ['touchstart', 'touchmove', 'touchend'].map(send), color: pz.area('a').style.getPropertyValue('-webkit-tap-highlight-color') };
        });
        // Firefox は、タップの色の style を持たない
        expect({ ...seen, notes: await take(page) }).toEqual({ left: [true, true, true], color: browserName === 'firefox' ? '' : 'rgba(0, 0, 0, 0)', notes: ['touchstart', 'touchmove', 'touchend'] });
    });

    test.describe('本物の指の入力 (CDP)', () => {
        test.skip(({ browserName }) => browserName !== 'chromium', '本物の指を 2 本以上動かせるのは CDP のある Chromium だけ');

        const send = async (page: Page, sequence: (typeof SEQUENCES)[number]): Promise<Note[]> => {
            await openPanZoom(page);
            const client = await page.context().newCDPSession(page);
            const TYPES: Record<string, 'touchStart' | 'touchMove' | 'touchEnd'> = { touchstart: 'touchStart', touchmove: 'touchMove', touchend: 'touchEnd' };
            for (const [type, touches] of sequence.steps) await client.send('Input.dispatchTouchEvent', { type: TYPES[type]!, touchPoints: touches.map(([id, x, y]) => ({ id, x, y })) });
            await pass(page, 1000);
            await panBy(page, 1, 0);
            return take(page);
        };

        test('1 本', async ({ page }) => {
            expect(await send(page, SEQUENCES[0]!)).toEqual(['touchstart 止', 'touchmove 止 既定止', ['a', 20, 5, 1, true], 'touchend 止', ['a', 21, 5, 1, false]]);
        });

        test('2 本を同時 (指ごとに 1 つずつイベントが届く)', async ({ page }) => {
            expect(await send(page, SEQUENCES[1]!)).toEqual(['touchstart 止', 'touchstart 止', 'touchmove 止 既定止', ['a', -260, -120, 1.4, true], 'touchend 止', 'touchend 止', ['a', -259, -120, 1.4, false]]);
        });
    });
});

test('指の使えない画面では、指の受け口もタップの色の style も付けない', async ({ page, browserName }) => {
    await openPanZoom(page);
    const seen = await page.evaluate(() => {
        const area = (window as unknown as PanZoomWindow).pz.area('a');
        return { points: navigator.maxTouchPoints, handler: 'ontouchstart' in area, color: area.style.getPropertyValue('-webkit-tap-highlight-color') };
    });
    expect(seen, browserName).toEqual({ points: 0, handler: false, color: '' });
});

test.describe('アプリの呼び出し', () => {
    test('panBy と zoomBy の値。上限と下限に丸めるのは zoomBy だけで、setTransform は丸めない。同じ値でも 1 回知らせる', async ({ page }) => {
        await openPanZoom(page);
        await setTransform(page, { x: 10, y: 20, k: 2 });
        await panBy(page, 30, -7);
        await panBy(page, 0, 0);
        await zoomBy(page, 1.5, { x: 100, y: 50 });
        await zoomBy(page, 100, { x: 100, y: 50 });
        await zoomBy(page, 2, { x: 100, y: 50 });
        await zoomBy(page, 0.0001, { x: 100, y: 50 });
        await setTransform(page, { x: 1, y: 2, k: 20 });
        await panBy(page, 1, 1);
        await zoomBy(page, 1, { x: 0, y: 0 });
        await setTransform(page, { x: 1, y: 2, k: 0.01 });
        await setTransform(page, { x: 1, y: 2, k: 0.01 });
        await setTransform(page, { x: Number.NaN, y: 2, k: 1 });
        await setTransform(page, { x: 1, y: 2, k: 0 });
        expect(await take(page)).toEqual([
            ['a', 10, 20, 2, false],
            ['a', 40, 13, 2, false],
            ['a', 40, 13, 2, false],
            ['a', 10, -5.5, 3, false],
            ['a', -140, -98, 8, false],
            ['a', -140, -98, 8, false],
            ['a', 98.5, 49.075, 0.05, false],
            ['a', 1, 2, 20, false],
            ['a', 2, 3, 20, false],
            ['a', 0.8, 1.2, 8, false],
            ['a', 1, 2, 0.01, false],
            ['a', 1, 2, 0.01, false],
        ]);
    });

    test('負のゼロを渡しても、表示位置は正のゼロになる', async ({ page }) => {
        await openPanZoom(page);
        const seen = await page.evaluate(() => {
            const view = (window as unknown as PanZoomWindow).pz.views.a!;
            const sign = (): string[] => {
                const { x, y } = view.getTransform();
                return [x, y].map((value) => (Object.is(value, -0) ? '-0' : String(value)));
            };
            view.setTransform({ x: -0, y: -0, k: 1 });
            const set = sign();
            view.zoomBy(2, { x: -0, y: -0 });
            const zoomed = sign();
            view.panBy(-0, -0);
            return { set, zoomed, panned: sign() };
        });
        expect(seen).toEqual({ set: ['0', '0'], zoomed: ['0', '0'], panned: ['0', '0'] });
    });

    test('隠れた図の全体表示と倍率 0 の focusNode は、倍率 0 を知らせる。そのあとの panBy(0, 0) は数でなくなる', async ({ page }) => {
        const errors = watchErrors(page);
        await openPanZoom(page);
        await page.evaluate(() => {
            const { pz } = window as unknown as PanZoomWindow;
            document.getElementById('a')!.style.display = 'none';
            pz.views.a!.fit();
        });
        const hidden = await take(page);
        await panBy(page, 0, 0);
        const panned = await take(page);
        await page.evaluate(() => {
            const { pz } = window as unknown as PanZoomWindow;
            document.getElementById('a')!.style.display = '';
            pz.views.a!.focusNode(1, 0);
        });
        const focused = (await take(page)).map((note) => (typeof note === 'string' ? note : [note[3], note[4]]));
        expect({ hidden, panned, focused }).toEqual({ hidden: [['a', 0, 0, 0, false]], panned: [['a', Number.NaN, Number.NaN, 0, false]], focused: [[0, false]] });
        expect(errors).toEqual([]);
    });

    test('view のない合成の押下は例外になり、操作は始まらない', async ({ page }) => {
        const errors = watchErrors(page);
        await openPanZoom(page);
        await roll(page, { x: 300, y: 200 }, { deltaY: 100 });
        await take(page);
        await page.evaluate(({ x, y }) => (window as unknown as PanZoomWindow).pz.fire('a', new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y })), BLANK);
        // 前のホイールの操作が続いている
        await panBy(page, 1, 0);
        await pass(page, 200);
        await panBy(page, 1, 0);
        await page.mouse.move(BLANK.x, BLANK.y);
        expect(moves(await take(page))).toEqual([['a', 39.834831, 25.889887, 0.870551, true], ['a', 40.834831, 25.889887, 0.870551, false]]);
        expect(errors.length).toBe(1);
    });

    test('捨てたあとは、例外を出さずに値を読み書きできる。何も知らせない', async ({ page }) => {
        const errors = watchErrors(page);
        await openPanZoom(page);
        const seen = await page.evaluate(() => {
            const { pz } = window as unknown as PanZoomWindow;
            const view = pz.views.a!;
            view.setTransform({ x: 5, y: 6, k: 2 });
            pz.take();
            pz.destroy('a');
            const values = [view.getTransform()];
            for (const call of [() => view.setTransform({ x: 1, y: 2, k: 3 }), () => view.panBy(10, 20), () => view.zoomBy(2, { x: 0, y: 0 }), () => view.fit(), () => view.focusNode(1, 1)]) {
                call();
                values.push(view.getTransform());
            }
            // fit と focusNode の値は文字の幅で変わるので、例外を出さないことだけを見る
            return { values: values.slice(0, 4), notes: pz.take() };
        });
        expect(seen).toEqual({
            values: [{ x: 5, y: 6, k: 2 }, { x: 1, y: 2, k: 3 }, { x: 11, y: 22, k: 3 }, { x: 22, y: 44, k: 6 }],
            notes: [],
        });
        expect(errors).toEqual([]);
    });
});
