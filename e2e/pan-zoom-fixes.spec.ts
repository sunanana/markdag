// パンとズームを自前のコードに置き換えたときに直した 3 つの動きを、ビルドした配布物で確かめる (先に npm run build)。
// - 操作の途中で図を捨てたら、その場で終わる: window と図の領域の受け口も、待っているタイマーも残さず、イベントも止めない
// - 縮めたか広げた親の中でも、図はマウスと同じ距離だけ動き、カーソル (2 本の指) の下の場所が動かない
// - パンになる押下が、押した所から 4px までのぶれなら、click が届き、動かさなかったときと同じに選べる。1 度でも 4px を超えて離れたら
//   (元の点に戻っても、離した点だけが離れていても) 届かない。ぶれている間も、図は動く
// 変わらないことを見るテストは、題の頭に「変わらない」と書く
import { expect, test, type Page } from '@playwright/test';
import { FIGURE, getTransform, openPanZoom, panBy, pass, roll, setTransform, spotOf, take, watchTimers, type FigureSpec, type Note, type PanZoomWindow, type Point, type Spot } from './pan-zoom-probe';
import { requireDist } from './teardown-probe';

test.beforeAll(requireDist);

const HOME = { x: 0, y: 0, k: 1 };
const SHOWN = { x: 140, y: 120, k: 1 };
const BLANK = { x: 800, y: 350 };

const moves = (notes: Note[]): Note[] => notes.filter((note) => typeof note !== 'string');

test.describe('操作の途中で図を捨てる', () => {
    test.use({ hasTouch: true });

    test('変わらない: 何も操作していない図を捨てると、受け口もタイマーも、描く前と同じ数に戻る', async ({ page }) => {
        await watchTimers(page);
        await openPanZoom(page, [], { clock: false });
        const seen = await page.evaluate(() => {
            const target = window as unknown as PanZoomWindow;
            const kept = (): { listeners: string[]; timers: number } => ({ listeners: target.liveListeners(), timers: target.pendingTimers() });
            const before = kept();
            target.pz.draw({});
            target.pz.destroy('a');
            return { before, after: kept() };
        });
        expect(seen.after).toEqual(seen.before);
    });

    // 捨てる直前までの操作。どれも合成のイベントで、1 回のスクリプトの中で行う (間に待ちが切れないように)
    const STAGES = ['押している間', '押して動かしている間', '動かして離した直後', 'ホイールの直後', 'ホイールの直後に押している間', '指が触れている間', '指を離した直後'] as const;

    for (const stage of STAGES) {
        test(`${stage}に捨てると、受け口もタイマーも残らず、そのあとの入力を受けも止めもしない`, async ({ page }) => {
            await watchTimers(page);
            await openPanZoom(page, [], { clock: false });
            const seen = await page.evaluate(
                ({ stage, BLANK }) => {
                    const target = window as unknown as PanZoomWindow;
                    const { pz } = target;
                    const kept = (): { listeners: string[]; timers: number } => ({ listeners: target.liveListeners(), timers: target.pendingTimers() });
                    const before = kept();
                    pz.draw({});
                    const area = pz.area('a');
                    const mouse = (type: string, x = BLANK.x): MouseEvent => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: BLANK.y, detail: 1 });
                    const wheel = (): WheelEvent => new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: 300, clientY: 200, deltaY: 100 });
                    if (stage.startsWith('ホイール')) area.dispatchEvent(wheel());
                    if (stage.includes('押し') || stage.startsWith('動かして')) area.dispatchEvent(mouse('mousedown'));
                    if (stage.includes('動かし')) document.body.dispatchEvent(mouse('mousemove', BLANK.x + 10));
                    if (stage.startsWith('動かして')) document.body.dispatchEvent(mouse('mouseup', BLANK.x + 10));
                    const place = (): string => JSON.stringify(pz.views.a!.getTransform());
                    const drawn = place();
                    if (stage.startsWith('指')) pz.touch('a', 'touchstart', [[1, 600, 300]], [[1, 600, 300]]);
                    if (stage === '指が触れている間') pz.touch('a', 'touchmove', [[1, 610, 300]], [[1, 610, 300]]);
                    if (stage === '指を離した直後') pz.touch('a', 'touchend', [], [[1, 600, 300]]);
                    // 操作の途中になっている (何も残っていないので通る、ではない)。触れているだけの指は、window の受け口もタイマーも使わないので、図が動くことで見る
                    const during = kept();
                    const begun = stage === '指が触れている間' ? place() !== drawn : during.listeners.length > before.listeners.length || during.timers > before.timers;
                    pz.destroy('a');
                    const after = kept();
                    pz.take();
                    const transform = place();
                    for (const event of [mouse('mousemove', BLANK.x + 30), mouse('mouseup'), mouse('click')]) document.body.dispatchEvent(event);
                    // 前の図の領域に届いた入力。領域はもうページにないので、図のあとに付けた受け口に届くかで、止められていないことを見る
                    const reached: string[] = [];
                    for (const type of ['touchstart', 'touchmove', 'wheel']) area.addEventListener(type, () => void reached.push(type), { passive: true });
                    const plain = [
                        area.dispatchEvent(pz.touchEvent(area, 'touchmove', [[1, 620, 300]], [[1, 620, 300]])),
                        area.dispatchEvent(pz.touchEvent(area, 'touchstart', [[2, 600, 300]], [[2, 600, 300]])),
                        area.dispatchEvent(pz.touchEvent(area, 'touchmove', [[2, 640, 300]], [[2, 640, 300]])),
                        area.dispatchEvent(wheel()),
                    ].every(Boolean);
                    return { begun, after: JSON.stringify(after) === JSON.stringify(before) ? '描く前と同じ' : after, notes: pz.take(), reached, plain, moved: place() !== transform };
                },
                { stage, BLANK },
            );
            expect(seen).toEqual({ begun: true, after: '描く前と同じ', notes: ['mousemove', 'mouseup', 'click'], reached: ['touchmove', 'touchstart', 'touchmove', 'wheel'], plain: true, moved: false });
        });
    }

    test('アプリに片付けを知らせるときには、もう受け口を外し終えている (その中で届いた mousemove で図は動かず、イベントも止まらない)', async ({ page }) => {
        await openPanZoom(page);
        const seen = await page.evaluate(({ x, y }) => {
            const { pz } = window as unknown as PanZoomWindow;
            const view = pz.views.a!;
            const send = (type: string, target: Element, clientX: number): void => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX, clientY: y }));
            const values: unknown[] = [];
            view.addHooks({
                onDestroy: () => {
                    send('mousemove', document.body, x + 50);
                    values.push(view.getTransform().x);
                },
            });
            send('mousedown', pz.area('a'), x);
            send('mousemove', document.body, x + 10);
            pz.take();
            pz.destroy('a');
            return { values, notes: pz.take() };
        }, BLANK);
        expect(seen).toEqual({ values: [10], notes: ['mousemove'] });
    });

    // 知らせの中で捨てる入力。戻ったあとのコードが、受け口とタイマーを付け直さない
    for (const input of ['ホイール', 'ドラッグの移動', 'zoomBy'] as const) {
        test(`表示位置の知らせの中で捨てる (${input}): 受け口もタイマーも残らない`, async ({ page }) => {
            await watchTimers(page);
            await openPanZoom(page, [], { clock: false });
            const seen = await page.evaluate(
                ({ input, x, y }) => {
                    const target = window as unknown as PanZoomWindow;
                    const { pz } = target;
                    const kept = (): { listeners: string[]; timers: number } => ({ listeners: target.liveListeners(), timers: target.pendingTimers() });
                    const before = kept();
                    // 引いた倍率では、ズームが箱の中身を代わりの絵にし、戻すタイマーを掛ける
                    pz.draw({ transform: { x: 0, y: 0, k: 0.2 } });
                    pz.onMoved = () => {
                        pz.onMoved = null;
                        pz.destroy('a');
                    };
                    const mouse = (type: string, clientX: number): MouseEvent => new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX, clientY: y });
                    if (input === 'ホイール') pz.fire('a', new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: 300, clientY: 200, deltaY: 100 }));
                    else if (input === 'zoomBy') pz.views.a!.zoomBy(0.9, { x: 50, y: 50 });
                    else {
                        pz.fire('a', mouse('mousedown', x));
                        document.body.dispatchEvent(mouse('mousemove', x + 10));
                    }
                    return { destroyed: pz.onMoved === null, before, after: kept() };
                },
                { input, ...BLANK },
            );
            expect(seen.destroyed).toBe(true);
            expect(seen.after).toEqual(seen.before);
        });
    }

    // 図を置く要素がカスタム要素なら、ズームが目印の属性を付けた瞬間に、アプリのコードが動く
    for (const input of ['ホイール', 'zoomBy'] as const) {
        test(`箱の中身を代わりの絵にする目印が付いた瞬間に捨てる (${input}): 受け口もタイマーも目印も残らない`, async ({ page }) => {
            await watchTimers(page);
            await openPanZoom(page, [], { clock: false });
            const seen = await page.evaluate((input) => {
                const target = window as unknown as PanZoomWindow;
                const kept = (): { listeners: string[]; timers: number } => ({ listeners: target.liveListeners(), timers: target.pendingTimers() });
                let marked: (() => void) | null = null;
                customElements.define(
                    'lod-watcher',
                    class extends HTMLElement {
                        static observedAttributes = ['data-lod'];
                        attributeChangedCallback(_name: string, _before: string | null, value: string | null): void {
                            if (value !== null) marked?.();
                        }
                    },
                );
                const host = document.body.appendChild(document.createElement('lod-watcher'));
                host.style.cssText = 'display: block; position: absolute; left: 0; top: 0; width: 900px; height: 400px';
                const before = kept();
                const { view } = target.lab.core.render(host, '# 図\n\n## 枝\n', { animate: false });
                view.setTransform({ x: 0, y: 0, k: 0.2 });
                let destroyed = 0;
                marked = () => {
                    destroyed += 1;
                    view.destroy();
                };
                if (input === 'zoomBy') view.zoomBy(0.9, { x: 50, y: 50 });
                else host.querySelector('.mdag-viewport')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: 300, clientY: 200, deltaY: 100 }));
                return { destroyed, before, after: kept(), mark: host.hasAttribute('data-lod') };
            }, input);
            expect(seen.destroyed).toBe(1);
            expect(seen.after).toEqual(seen.before);
            expect(seen.mark).toBe(false);
        });
    }

    // 続けて回すホイールは、待ちのタイマーを 1 回ごとに掛け直す。捨てるときには、図がほかのことに使うタイマーも止めるので、ホイールの間に掛けたものだけを見る
    for (const count of [1, 50]) {
        test(`ホイールを続けて ${count} 回回してから捨てる: ホイールの間に掛けたタイマーのうち、捨てるときに止めるのは最後の 1 つだけ`, async ({ page }) => {
            await openPanZoom(page, [], { clock: false });
            const { started, stopped } = await page.evaluate((count) => {
                const { pz } = window as unknown as PanZoomWindow;
                const { setTimeout: start, clearTimeout: cancel } = window;
                const started: number[] = [];
                const stopped: number[] = [];
                pz.draw({});
                window.setTimeout = ((...args: Parameters<typeof start>) => {
                    const id = Number(start.apply(window, args));
                    started.push(id);
                    return id;
                }) as typeof window.setTimeout;
                for (let index = 0; index < count; index += 1) pz.fire('a', new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: 300, clientY: 200, deltaY: index % 2 ? 10 : -10 }));
                window.setTimeout = start;
                window.clearTimeout = (id) => {
                    if (started.includes(Number(id))) stopped.push(Number(id));
                    cancel.call(window, id);
                };
                pz.destroy('a');
                window.clearTimeout = cancel;
                return { started, stopped };
            }, count);
            expect(started).toHaveLength(count);
            expect(stopped).toEqual(started.slice(-1));
        });
    }

    test('ドラッグの途中に同じ要素へ描き直すと、続きの移動は新しい図を動かさず、止まりもしない。次の click も届く', async ({ page }) => {
        await openPanZoom(page);
        await page.mouse.move(BLANK.x, BLANK.y);
        await page.mouse.down();
        await page.mouse.move(BLANK.x + 10, BLANK.y);
        await take(page);
        await page.evaluate(() => {
            const { pz, lab } = window as unknown as PanZoomWindow;
            pz.views.a = lab.core.render(document.getElementById('a')!, '# 新しい図\n\n## 枝\n', { animate: false }).view;
            pz.views.a.setTransform({ x: 0, y: 0, k: 1 });
        });
        await page.mouse.move(BLANK.x + 30, BLANK.y);
        await page.mouse.up();
        // 押した要素がもうないので、ブラウザはこの押下の click を作らない。ページの時計は止めてあるので、止める受け口が残っていれば、次の click も止まる
        await page.evaluate(() => (window as unknown as PanZoomWindow).pz.fire('a', new MouseEvent('click', { bubbles: true, cancelable: true, view: window })));
        expect(await take(page)).toEqual(['mousemove', 'mouseup', 'click']);
        expect(await page.evaluate(() => (window as unknown as PanZoomWindow).pz.views.a!.getTransform())).toEqual(HOME);
    });

    test('変わらない: 1 つの図のドラッグの途中に別の図を捨てても、ドラッグは続く', async ({ page }) => {
        await openPanZoom(page, [{ name: 'a' }, { name: 'b' }]);
        // b を 1 度押して離しておく
        await page.mouse.click(BLANK.x, 650);
        await page.mouse.move(BLANK.x, BLANK.y);
        await page.mouse.down();
        await page.mouse.move(BLANK.x + 10, BLANK.y);
        await take(page);
        await page.evaluate(() => (window as unknown as PanZoomWindow).pz.destroy('b'));
        await page.mouse.move(BLANK.x + 20, BLANK.y);
        await page.mouse.up();
        expect(await take(page)).toEqual(['mousemove 止 既定止', ['a', 20, 0, 1, true], 'mouseup 止 既定止', 'click 止 既定止']);
    });
});

test.describe('大きさの変わった親の中', () => {
    test.use({ hasTouch: true });

    const PARENTS: Array<{ name: string; parent: Record<string, string> }> = [
        { name: 'transform: scale(0.5)', parent: { transform: 'scale(0.5)', transformOrigin: '0 0' } },
        { name: 'transform: scale(2)', parent: { transform: 'scale(2)', transformOrigin: '0 0' } },
        { name: 'zoom: 0.5', parent: { zoom: '0.5' } },
    ];
    // 図の中の目印 (文書の根の箱) の、画面の上の左上と幅
    const mark = (page: Page): Promise<{ x: number; y: number; width: number }> =>
        page.evaluate(() => {
            const { left, top, width } = document.querySelector('#a .mdag-box')!.getBoundingClientRect();
            return { x: left, y: top, width };
        });
    // 画面の px での誤差。文字の箱の位置は、ブラウザのレイアウトの最小単位に丸められる
    const near = (seen: number, wanted: number, what: string): void => expect(Math.abs(seen - wanted), `${what}: ${seen} (${wanted} のはず)`).toBeLessThan(0.2);
    // 前に from の下にあった図の点が、ratio 倍になって to の下にある
    const follows = async (page: Page, before: { x: number; y: number; width: number }, from: Point, to: Point, ratio: number, what: string): Promise<void> => {
        const after = await mark(page);
        near(after.x, to.x + (before.x - from.x) * ratio, `${what} の横`);
        near(after.y, to.y + (before.y - from.y) * ratio, `${what} の縦`);
        near(after.width, before.width * ratio, `${what} の幅`);
    };
    // 図の右下寄りの、何もない所 (画面の px)
    const blankIn = (page: Page): Promise<Point> =>
        page.evaluate(() => {
            const { left, top, width, height } = document.getElementById('a')!.getBoundingClientRect();
            return { x: Math.round(left + Math.min(width * 0.5, 1000)), y: Math.round(top + Math.min(height * 0.9, 650)) };
        });

    for (const { name, parent } of PARENTS) {
        test(`${name}: ドラッグでは、図がマウスと同じ距離だけ動く`, async ({ page }) => {
            await openPanZoom(page, [{ parent, transform: SHOWN }]);
            const from = await blankIn(page);
            const before = await mark(page);
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            for (const [dx, dy] of [[40, 0], [40, -24], [-16, 8]] as const) {
                await page.mouse.move(from.x + dx, from.y + dy);
                await follows(page, before, from, { x: from.x + dx, y: from.y + dy }, 1, `(${dx}, ${dy}) のドラッグ`);
            }
            await page.mouse.up();
        });

        test(`${name}: ホイールでは、カーソルの下の場所が動かない。続けて回す間にカーソルを動かしても同じ`, async ({ page }) => {
            await openPanZoom(page, [{ parent, transform: SHOWN }]);
            const first = await blankIn(page);
            const second = { x: first.x - 60, y: first.y - 40 };
            let before = await mark(page);
            for (const [point, deltaY, ratio] of [[first, -100, 2 ** 0.2], [first, -100, 2 ** 0.2], [second, 50, 2 ** -0.1]] as const) {
                await page.evaluate(
                    ([point, deltaY]) => (window as unknown as PanZoomWindow).pz.fire('a', new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: point.x, clientY: point.y, deltaY })),
                    [point, deltaY] as const,
                );
                await follows(page, before, point, point, ratio, `(${point.x}, ${point.y}) のホイール`);
                before = await mark(page);
            }
        });

        test(`${name}: 2 本の指では、それぞれの指の下の場所が動かない`, async ({ page }) => {
            await openPanZoom(page, [{ parent, transform: SHOWN }]);
            const center = await blankIn(page);
            const at = (dx: number, dy: number): Point => ({ x: center.x + dx, y: center.y + dy });
            const touch = (type: string, points: Point[], changed = points): Promise<boolean> =>
                page.evaluate(
                    ([type, points, changed]) => (window as unknown as PanZoomWindow).pz.touch('a', type, points.map(({ x, y }, id) => [id + 1, x, y]), changed.map(({ x, y }, id) => [id + 1, x, y])),
                    [type, points, changed] as const,
                );
            const before = await mark(page);
            await touch('touchstart', [at(-40, 0), at(40, 0)]);
            await touch('touchmove', [at(-60, 10), at(60, 10)]);
            await follows(page, before, at(-40, 0), at(-60, 10), 1.5, '1 本目の指');
            await follows(page, before, at(40, 0), at(60, 10), 1.5, '2 本目の指');
            await touch('touchend', [], [at(-60, 10), at(60, 10)]);
        });
    }

    // ---- 操作の途中で親の倍率が変わる ----
    // 親が動かした分は図に残り、変わった直後にカーソルや指の下にあった図の点が、続きの操作でもその下にある。見る人が動かしていないのに図が跳ぶことはない

    const scaled = (x: number, y = x): string => `scale(${x}, ${y})`;
    const resize = (page: Page, width: number, height: number, transform: string): Promise<void> =>
        page.evaluate(
            ({ width, height, transform }) => {
                Object.assign(document.getElementById('a')!.style, { width: `${width}px`, height: `${height}px` });
                Object.assign(document.getElementById('a-parent')!.style, { transformOrigin: '0 0', transform });
            },
            { width, height, transform },
        );
    const areaSize = (page: Page): Promise<number[]> =>
        page.evaluate(() => {
            const { width, height } = (window as unknown as PanZoomWindow).pz.area('a').getBoundingClientRect();
            return [width, height];
        });

    // 図を大きくした分だけ親が縮めると、画面の上の大きさは変わらないのに、図の中の 1px の大きさは変わる
    const DRAGS = [
        { name: '親の倍率だけが変わる (0.5 倍から 0.8 倍)', first: [900, 400, 0.5], second: [900, 400, 0.8], from: { x: 225, y: 180 }, isSameSize: false },
        { name: '画面の上の大きさは同じ (0.5 倍の 600 x 300 から 0.75 倍の 400 x 200)', first: [600, 300, 0.5], second: [400, 200, 0.75], from: { x: 200, y: 135 }, isSameSize: true },
        { name: '寸法の端数だけが変わり、画面の上の大きさは同じ (一辺 299.75 から 300.25)', first: [299.75, 299.75, 600 / 299.75], second: [300.25, 300.25, 600 / 300.25], from: { x: 540, y: 220 }, isSameSize: true },
    ] as const;
    for (const { name, first, second, from, isSameSize } of DRAGS) {
        test(`ドラッグの途中で${name}: 変わった直後にマウスの下にあった場所が、動かしたあともその下にある`, async ({ page }) => {
            await openPanZoom(page, [{ transform: SHOWN }]);
            await resize(page, first[0], first[1], scaled(first[2]));
            const size = await areaSize(page);
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            await page.mouse.move(from.x + 10, from.y);
            await resize(page, second[0], second[1], scaled(second[2]));
            if (isSameSize) for (const [index, value] of (await areaSize(page)).entries()) expect(value).toBeCloseTo(size[index]!, 3);
            const before = await mark(page);
            await page.mouse.move(from.x + 50, from.y - 20);
            await follows(page, before, { x: from.x + 10, y: from.y }, { x: from.x + 50, y: from.y - 20 }, 1, name);
            await page.mouse.up();
        });
    }

    for (const [name, width, height, transform] of [
        ['幅と高さ', 1200, 600, scaled(0.5)],
        ['幅だけ', 1200, 300, scaled(0.5, 1)],
        ['高さだけ', 600, 600, scaled(1, 0.5)],
    ] as const) {
        test(`続けて回すホイールの途中で、親の倍率と図の寸法 (${name}) が変わり、画面の上の大きさは同じ: カーソルの下の場所が動かない`, async ({ page }) => {
            const point = { x: 100, y: 100 };
            await openPanZoom(page, [{ transform: SHOWN }]);
            await resize(page, 600, 300, scaled(1));
            await roll(page, point, { deltaY: -100 });
            await resize(page, width, height, transform);
            expect(await areaSize(page)).toEqual([600, 300]);
            const before = await mark(page);
            await roll(page, point, { deltaY: -100 });
            await follows(page, before, point, point, 2 ** 0.2, name);
        });
    }

    // 指を、番号と画面の点で並べて届ける。points は触れている指の全部、changed は変わった指の番号 (離れた指は lifted に書く)
    const touch = (page: Page, type: string, points: Record<number, Point>, changed: number[], lifted: Record<number, Point> = {}): Promise<boolean> =>
        page.evaluate(
            ([type, points, changed, lifted]) => {
                const list = (items: Record<number, Point>): Array<[number, number, number]> => Object.entries(items).map(([id, { x, y }]) => [Number(id), x, y]);
                return (window as unknown as PanZoomWindow).pz.touch('a', type, list(points), list({ ...points, ...lifted }).filter(([id]) => changed.includes(id)));
            },
            [type, points, changed, lifted] as const,
        );
    const LEFT = { x: 100, y: 100 };
    const RIGHT = { x: 200, y: 100 };
    // 図を描き、置いた指に触れてから、画面の上の大きさは同じまま、親の倍率を半分にする
    const touchThenShrink = async (page: Page, points: Record<number, Point>, transform = SHOWN): Promise<void> => {
        await openPanZoom(page, [{ transform }]);
        await resize(page, 600, 300, scaled(1));
        await touch(page, 'touchstart', points, Object.keys(points).map(Number));
        await resize(page, 1200, 600, scaled(0.5));
    };

    // 2 本が別々の要素に触れていると、touchmove は要素ごとに分かれて届き、触れている指の一覧には、どちらのイベントでも 2 本の新しい場所が入っている
    test('変わらない: 2 本の指の動きが 1 本ずつのイベントに分かれて届くと、図も 1 本ずつ進む', async ({ page }) => {
        await openPanZoom(page, [{ transform: SHOWN }]);
        await touch(page, 'touchstart', { 1: { x: 300, y: 200 }, 2: { x: 500, y: 200 } }, [1, 2]);
        const moved = { 1: { x: 280, y: 200 }, 2: { x: 540, y: 200 } };
        await touch(page, 'touchmove', moved, [1]);
        await touch(page, 'touchmove', moved, [2]);
        expect(moves(await take(page)).map((note) => note[3])).toEqual([1.1, 1.3]);
    });

    for (const [name, left, right, changed] of [
        ['右の指 (2 本目)', LEFT, { x: 240, y: 100 }, 2],
        ['左の指 (1 本目)', { x: 60, y: 100 }, RIGHT, 1],
    ] as const) {
        test(`2 本の指の途中で親の倍率が変わり、${name}だけを動かす: 変わった直後にそれぞれの指の下にあった場所が、動かしたあともその下にある`, async ({ page }) => {
            await touchThenShrink(page, { 1: LEFT, 2: RIGHT });
            const before = await mark(page);
            await touch(page, 'touchmove', { 1: left, 2: right }, [changed]);
            await follows(page, before, LEFT, left, 1.4, '左の指');
            await follows(page, before, RIGHT, right, 1.4, '右の指');
            expect((await getTransform(page)).k).toBeCloseTo(1.4, 6);
        });
    }

    test('1 本目の指を置き、親の倍率が変わったあとに 2 本目を置いて動かす: 倍率は指の間の距離の比だけ変わり、どちらの指の下の場所も動かない', async ({ page }) => {
        await touchThenShrink(page, { 1: LEFT });
        const before = await mark(page);
        const [placed, moved] = [{ x: 50, y: 50 }, { x: 46, y: 46 }];
        await touch(page, 'touchstart', { 1: LEFT, 2: placed }, [2]);
        await touch(page, 'touchmove', { 1: LEFT, 2: moved }, [2]);
        await follows(page, before, LEFT, LEFT, 1.08, '1 本目の指');
        await follows(page, before, placed, moved, 1.08, '2 本目の指');
        expect((await getTransform(page)).k).toBeCloseTo(1.08, 6);
    });

    test('2 本の指の途中で親の倍率が変わり、右の指を離して左の指を動かす: 左の指の下にあった場所が、動かしたあともその下にある', async ({ page }) => {
        await touchThenShrink(page, { 1: LEFT, 2: RIGHT });
        const before = await mark(page);
        await touch(page, 'touchend', { 1: LEFT }, [2], { 2: RIGHT });
        await touch(page, 'touchmove', { 1: { x: 110, y: 100 } }, [1]);
        await follows(page, before, LEFT, { x: 110, y: 100 }, 1, '左の指');
    });

    test('2 本の指の途中で親の倍率が変わり、そこで始めてホイールを回す: カーソルの下の場所が動かない', async ({ page }) => {
        const point = { x: 150, y: 120 };
        await touchThenShrink(page, { 1: LEFT, 2: RIGHT });
        const before = await mark(page);
        await roll(page, point, { deltaY: -100 });
        await follows(page, before, point, point, 2 ** 0.2, 'カーソル');
    });

    for (const [name, change] of [
        ['アプリが図を動かしてから', (page: Page) => panBy(page, 20, 0)],
        ['ホイールで拡大してから', (page: Page) => roll(page, { x: 150, y: 120 }, { deltaY: -100 })],
    ] as const) {
        test(`2 本の指の途中で親の倍率が変わり、${name}右の指だけを動かす: それぞれの指の下にあった場所が、動かしたあともその下にある`, async ({ page }) => {
            await touchThenShrink(page, { 1: LEFT, 2: RIGHT });
            await change(page);
            const before = await mark(page);
            const moved = { x: 240, y: 100 };
            await touch(page, 'touchmove', { 1: LEFT, 2: moved }, [2]);
            await follows(page, before, LEFT, LEFT, 1.4, '左の指');
            await follows(page, before, RIGHT, moved, 1.4, '右の指');
        });
    }

    test('変わらない: 3 本の指の途中で親の倍率が変わり、3 本目だけを動かしても、図は動かない', async ({ page }) => {
        const third = { x: 300, y: 200 };
        await touchThenShrink(page, { 1: LEFT, 2: RIGHT, 3: third });
        await touch(page, 'touchmove', { 1: LEFT, 2: RIGHT, 3: { x: 340, y: 230 } }, [3]);
        const { x, y, k } = await getTransform(page);
        expect([x, y, k]).toEqual([expect.closeTo(SHOWN.x, 6), expect.closeTo(SHOWN.y, 6), expect.closeTo(1, 6)]);
    });

    // 始まりを 2 倍にして、「今の倍率のまま」と「1 倍に戻す」を見分ける
    const DOUBLED = { ...SHOWN, k: 2 };
    for (const [name, open] of [
        ['', (page: Page, points: Record<number, Point>) => openPanZoom(page, [{ transform: DOUBLED }]).then(() => touch(page, 'touchstart', points, [1, 2, 3]))],
        ['、途中で親の倍率が変わる', (page: Page, points: Record<number, Point>) => touchThenShrink(page, points, DOUBLED)],
    ] as const) {
        test(`2 本の指を同じ点に置き${name}、3 本目だけを動かす: 図は動かず、指を離したあとのホイールで拡大できる`, async ({ page }) => {
            await open(page, { 1: LEFT, 2: LEFT, 3: { x: 300, y: 200 } });
            const lifted = { 1: LEFT, 2: LEFT, 3: { x: 340, y: 230 } };
            await touch(page, 'touchmove', lifted, [3]);
            const near = (value: number): unknown => expect.closeTo(value, 6);
            expect(await getTransform(page)).toEqual({ x: near(DOUBLED.x), y: near(DOUBLED.y), k: near(DOUBLED.k) });
            await touch(page, 'touchend', {}, [1, 2, 3], lifted);
            await pass(page, 1000);
            const before = await mark(page);
            await roll(page, LEFT, { deltaY: -100 });
            await follows(page, before, LEFT, LEFT, 2 ** 0.2, 'ホイール');
        });
    }

    test('変わらない: 2 本の指の途中で、親の倍率は同じまま図の場所だけが動くと、動かした指の点だけを新しい場所で読む', async ({ page }) => {
        await openPanZoom(page, [{}]);
        await touch(page, 'touchstart', { 1: LEFT, 2: RIGHT }, [1, 2]);
        await page.evaluate(() => (document.getElementById('a')!.style.marginLeft = '50px'));
        await take(page);
        await touch(page, 'touchmove', { 1: LEFT, 2: { x: 240, y: 100 } }, [2]);
        expect(moves(await take(page))).toEqual([['a', 10, 10, 0.9, true]]);
    });
});

// ---- 押した所からのぶれ ----

// ぶれ方: 途中の点 (押した所からの px)、離す点 (最後の途中の点と違うときだけ書く)、4px までか
interface Wobble {
    name: string;
    path: Array<[number, number]>;
    release?: [number, number];
    small: boolean;
}
const STILL: Wobble = { name: '動かさない', path: [], small: true };
const WOBBLES: Wobble[] = [
    { name: '1px', path: [[1, 0]], small: true },
    { name: 'ちょうど 4px', path: [[4, 0]], small: true },
    { name: '斜めに 3px と 3px', path: [[3, 3]], small: false },
    { name: '3px 動かして戻る', path: [[3, 0], [0, 0]], small: true },
    { name: '5px 動かして戻る', path: [[5, 0], [0, 0]], small: false },
    { name: '途中は 2px で、離した点が 5px', path: [[2, 0]], release: [5, 0], small: false },
];

// 押して、ぶれて、離す。離す点が最後の途中の点と違うのは本物のマウスでは起こせないので、そのときだけ、ブラウザが送る順の合成のイベントで行う
async function wobble(page: Page, point: Point, { path, release }: Wobble): Promise<void> {
    if (!release) {
        await page.mouse.move(point.x, point.y);
        await take(page);
        await page.mouse.down();
        for (const [dx, dy] of path) await page.mouse.move(point.x + dx, point.y + dy);
        await page.mouse.up();
        return;
    }
    await take(page);
    await page.evaluate(
        ({ point, path, release }) => {
            const at = ([dx, dy]: [number, number]): Point => ({ x: point.x + dx, y: point.y + dy });
            const hit = ({ x, y }: Point): Element => document.elementFromPoint(x, y)!;
            const send = (kind: 'pointer' | 'mouse', type: string, target: Element, { x, y }: Point, buttons: number): boolean => {
                const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons, detail: kind === 'mouse' ? 1 : 0 };
                return target.dispatchEvent(kind === 'pointer' ? new PointerEvent(type, { ...init, pointerId: 1, isPrimary: true, pointerType: 'mouse' }) : new MouseEvent(type, init));
            };
            const pressed = hit(point);
            // 押下の既定の動きを止めると、ブラウザは click のほかのマウスのイベントを送らない
            const plain = send('pointer', 'pointerdown', pressed, point, 1);
            if (plain) send('mouse', 'mousedown', pressed, point, 1);
            for (const step of path) {
                send('pointer', 'pointermove', hit(at(step)), at(step), 1);
                if (plain) send('mouse', 'mousemove', hit(at(step)), at(step), 1);
            }
            const end = at(release);
            send('pointer', 'pointerup', hit(end), end, 0);
            if (plain) send('mouse', 'mouseup', hit(end), end, 0);
            const released = hit(end);
            let common: Element | null = pressed;
            while (common && !common.contains(released)) common = common.parentElement;
            if (common) send('mouse', 'click', common, end, 0);
        },
        { point, path: path as Array<[number, number]>, release },
    );
}

// 結果のうち、click が届いたかと、図が受けたクリックと選択だけ
const outcome = (notes: Note[]): Note[] => notes.filter((note) => typeof note === 'string' && !/^mouse/.test(note));

interface Scene {
    name: string;
    spec: FigureSpec;
    // 描いたあとに、押す前の状態にする
    ready?: (page: Page) => Promise<void>;
    spots: Array<[Spot, Note[]]>;
}

const tool = (page: Page): Promise<string | null> => page.locator('#a').getAttribute('data-editor-tool');
const clickText = (page: Page, text: string, modifiers: Array<'Shift'> = []): Promise<void> => page.locator('#a .mdag-content').getByText(text, { exact: true }).click({ modifiers });
const selectNode = (page: Page): Promise<void> => clickText(page, 'A1');
const pickTarget = async (page: Page): Promise<void> => {
    await clickText(page, 'A1');
    await clickText(page, 'A2', ['Shift']);
    await page.locator('#a .mdag-editor-bar-button[data-command="join-existing"]').click();
    expect(await tool(page)).toBe('join-target');
};
const holdSpace = async (page: Page): Promise<void> => {
    await page.keyboard.down('Space');
    await expect(page.locator('#a')).toHaveAttribute('data-drag-to-pan', 'both');
};
const useHand = (page: Page): Promise<void> => page.locator('#a .mdag-editor-tool[data-tool="hand"]').click();

// 1 つの場面と押す所とぶれ方を、描き直してから試す
async function attempt(page: Page, { spec, ready }: Scene, spot: Spot, way: Wobble): Promise<{ notes: Note[]; tool: string | null }> {
    await page.keyboard.up('Space');
    await page.evaluate((spec) => (window as unknown as PanZoomWindow).pz.draw(spec), { transform: SHOWN, ...spec });
    await pass(page, 1000);
    await ready?.(page);
    const point = await spotOf(page, spot);
    await wobble(page, point, way);
    await pass(page, 1000);
    const notes = await take(page);
    return { notes, tool: await tool(page) };
}

test.describe('パンになる押下のぶれ', () => {
    const SCENES: Scene[] = [
        {
            name: '閲覧',
            spec: {},
            spots: [
                ['線', ['click', 'a 線の選択 あり', 'a 線のクリック']],
                ['枠', ['click', 'a 枠の選択 g', 'a 枠のクリック g']],
                ['余白', ['click']],
            ],
        },
        {
            name: '閲覧で、線を選んだあと',
            spec: {},
            ready: (page) => page.evaluate(() => (window as unknown as PanZoomWindow).pz.views.a!.selectEdge(document.querySelector<SVGElement>('#a .mdag-edge-hit')!.dataset.key!)),
            spots: [['何もない所', ['click', 'a 線の選択 なし', 'a 何もない所のクリック']]],
        },
        {
            name: 'GUI 編集の選択ツールで、ノードを選び、Space を押しながら',
            spec: { edit: true },
            ready: async (page) => {
                await selectNode(page);
                await holdSpace(page);
            },
            spots: [
                ['線', ['click', 'a 線の選択 あり', 'a 選択 edge', 'a 線のクリック']],
                ['枠', ['click', 'a 枠の選択 g', 'a 選択 group', 'a 枠のクリック g']],
                ['何もない所', ['click', 'a 選択 none', 'a 何もない所のクリック']],
            ],
        },
        {
            name: 'GUI 編集の手のひらツールで、ノードを選んだあと',
            spec: { edit: true },
            ready: async (page) => {
                await selectNode(page);
                await useHand(page);
            },
            spots: [
                ['線', ['click', 'a 線の選択 あり', 'a 選択 edge', 'a 線のクリック']],
                ['枠', ['click', 'a 枠のクリック g']],
                ['何もない所', ['click', 'a 何もない所のクリック']],
            ],
        },
    ];

    for (const scene of SCENES) {
        for (const [spot, wanted] of scene.spots) {
            test(`${scene.name}、${spot}を押す: 4px までのぶれは、動かさないときと同じ。超えたら click はどこにも届かず、選択も変わらない`, async ({ page }) => {
                test.setTimeout(60_000);
                await openPanZoom(page, []);
                const seen: Record<string, Note[]> = {};
                const expected: Record<string, Note[]> = {};
                for (const way of [STILL, ...WOBBLES]) {
                    const { notes } = await attempt(page, scene, spot, way);
                    seen[way.name] = [...moves(notes), ...outcome(notes)];
                    // 図の動きは、ぶれの大きさによらず、途中の点のとおり
                    expected[way.name] = [...way.path.map(([dx, dy]): Note => ['a', SHOWN.x + dx, SHOWN.y + dy, 1, true]), ...(way.small ? wanted : ['click 止 既定止'])];
                }
                expect(seen).toEqual(expected);
            });
        }
    }

    test('GUI 編集で合流先を選ぶ途中に、Space を押しながら何もない所を押す: 4px までのぶれなら合流先選びが終わり、超えたら続く', async ({ page }) => {
        test.setTimeout(60_000);
        await openPanZoom(page, []);
        const scene: Scene = {
            name: '',
            spec: { edit: true },
            ready: async (page) => {
                await pickTarget(page);
                await holdSpace(page);
            },
            spots: [],
        };
        const seen: Record<string, string | null> = {};
        for (const way of [STILL, ...WOBBLES]) seen[way.name] = (await attempt(page, scene, '何もない所', way)).tool;
        expect(seen).toEqual(Object.fromEntries([STILL, ...WOBBLES].map(({ name, small }) => [name, small ? 'select' : 'join-target'])));
    });

    test('縮めた親の中でも、ぶれは画面の px で数える', async ({ page }) => {
        await openPanZoom(page, [{ parent: { transform: 'scale(0.5)', transformOrigin: '0 0' } }]);
        const point = { x: Math.round(FIGURE.width * 0.45), y: Math.round(FIGURE.height * 0.45) };
        const seen: Record<string, Note[]> = {};
        for (const step of [4, 5]) {
            await wobble(page, point, { name: '', path: [[step, 0]], small: true });
            await pass(page);
            seen[`${step}px`] = outcome(await take(page));
        }
        expect(seen).toEqual({ '4px': ['click', 'a 何もない所のクリック'], '5px': ['click 止 既定止'] });
    });

    // Chromium は、pointerdown を小数の位置で、click を小数を切り捨てた位置で届ける。click を届けるかは 4px で決めるが、
    // 枠のクリックとして扱うかは pointerdown からの距離で決めるので、縦横それぞれ 1px 未満だけ短くなる
    test('小数の点で押したとき、2px のぶれなら枠を選べる。4px では click は届くが、枠は選ばれない (Chromium)', async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', '押した点が小数で届くのは Chromium だけ');
        await openPanZoom(page, []);
        const seen: Record<string, Note[]> = {};
        for (const step of [2, 4]) {
            await page.evaluate((spec) => (window as unknown as PanZoomWindow).pz.draw(spec), { transform: SHOWN });
            const spot = await spotOf(page, '枠');
            await wobble(page, { x: spot.x + 0.75, y: spot.y + 0.75 }, { name: '', path: [[-step, 0]], small: true });
            await pass(page);
            seen[`${step}px`] = outcome(await take(page));
        }
        expect(seen).toEqual({ '2px': ['click', 'a 枠の選択 g', 'a 枠のクリック g'], '4px': ['click'] });
    });
});

test.describe('変わらない: パンにならない押下のぶれ', () => {
    const SELECTED: Scene = { name: '選択ツール', spec: { edit: true }, ready: selectNode, spots: [] };
    // 選択ツールの押下は、4px を超えると矩形選択になる。押した所へ戻って離せば、動かさないときと同じに選ぶ
    const EMPTY: Note = 'a 選択 none';
    const CASES: Array<[Spot, Note[]]> = [
        ['線', ['a 線の選択 あり', 'a 選択 edge', 'a 線のクリック']],
        ['枠', ['a 枠の選択 g', 'a 選択 group', 'a 枠のクリック g']],
        ['何もない所', [EMPTY, 'a 何もない所のクリック']],
    ];
    for (const [spot, chosen] of CASES) {
        test(`GUI 編集の選択ツールで${spot}を押す`, async ({ page }) => {
            test.setTimeout(60_000);
            await openPanZoom(page, []);
            const seen: Record<string, Note[]> = {};
            for (const way of [STILL, ...WOBBLES]) seen[way.name] = (await attempt(page, SELECTED, spot, way)).notes;
            const clicked: Note[] = ['click', ...chosen];
            expect(seen).toEqual({
                動かさない: clicked,
                '1px': clicked,
                'ちょうど 4px': clicked,
                '斜めに 3px と 3px': [EMPTY, 'click'],
                '3px 動かして戻る': clicked,
                // 何もない所では、矩形選択でもう選択が外れている
                '5px 動かして戻る': [EMPTY, 'click', ...chosen.filter((note) => note !== EMPTY)],
                // 合成のイベントなので、矩形が始まる前に離している
                '途中は 2px で、離した点が 5px': ['click'],
            });
        });
    }

    test('GUI 編集で合流先を選ぶ途中に、何もない所を押す', async ({ page }) => {
        test.setTimeout(60_000);
        await openPanZoom(page, []);
        const seen: Record<string, string | null> = {};
        for (const way of [STILL, ...WOBBLES]) seen[way.name] = (await attempt(page, { ...SELECTED, ready: pickTarget }, '何もない所', way)).tool;
        expect(seen).toEqual({
            動かさない: 'select',
            '1px': 'select',
            'ちょうど 4px': 'select',
            '斜めに 3px と 3px': 'join-target',
            '3px 動かして戻る': 'select',
            // パンになる押下と違い、離した点だけを見る
            '5px 動かして戻る': 'select',
            '途中は 2px で、離した点が 5px': 'join-target',
        });
    });

    test('GUI 編集の選択ツールで枠のラベルをダブルクリックし、2 回目が 3px ぶれても、名前の入力が 1 つ開く', async ({ page }) => {
        await openPanZoom(page, [{ edit: true, transform: SHOWN }]);
        const { x, y } = await spotOf(page, '枠');
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.up();
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.move(x + 3, y);
        await page.mouse.up({ clickCount: 2 });
        await pass(page, 1000);
        await expect(page.locator('#a .mdag-editor-name-input')).toHaveCount(1);
    });
});
