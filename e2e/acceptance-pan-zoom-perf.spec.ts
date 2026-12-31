// 受け入れの例 pan-zoom-perf の挙動の面。置き場の behavior/ の例を 1 件ずつ回す。
// 今のビルドの dist で、例を書き起こした頁と同じ文書を単体の HTML にし、chromium で例の conditions の大きさ (1600x896、deviceScaleFactor 2、dpr1 の例は 1) で開いて、
// 公開の API の値、図の DOM の形、外と内の層の transform、LoD (data-lod) の付け外し、マウスの下の要素とカーソルを読み、expect.yaml の期待と照合する。
// 「0.13.0 と同じ」を確かめる例と sweep は、0.13.0 の単体の HTML (docs/ignore の records/baseline/measure.html) にも同じ手順を回して比べる。
// 手順は例を書き起こした道具 (計画の tools/examples-behavior.ts と tools/cursor.ts) と同じ定義にする。期待はここに写さない。先に npm run build。
// 時刻を見る例は、時刻を頁の中の performance.now と MutationObserver で取る (Node との往復の遅れを測らないため)。
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
    APPROVED_BEHAVIOR_COUNT,
    atLeastOf,
    baselineHtml,
    baselineHtmlWithData,
    baselinePageUrl,
    behaviorNames,
    compareValue,
    currentPageHtml,
    dataBlockOf,
    inRange,
    listBehaviorExamples,
    pointsOf,
    rangeOf,
    readText,
    requireInputs,
    sceneTransform,
    specOf,
    sweepCells,
    unknownKeys,
    windowOf,
    zuPageHtml,
    type BehaviorExample,
} from '../test/acceptance/pan-zoom-perf-examples';

const EXAMPLES = listBehaviorExamples();
// 手順の中のノード (tools/examples-behavior.ts と同じ)。FOLD_NODE は閉じる枝、FOCUS_NODE は focusNode で寄せるノード
const FOLD_NODE = 38;
const FOCUS_NODE = 60;
const WAIT = 60_000;

interface Transform {
    x: number;
    y: number;
    k: number;
}

interface ViewState {
    transform: Transform;
    pan: string | null;
    canvas: string;
    lod: boolean;
    popover: boolean;
    folded: number;
    dark: boolean;
    dpr: number;
}

interface Size {
    width: number;
    height: number;
    deviceScaleFactor: number;
}

interface Opened {
    page: Page;
    errors: string[];
}

interface RunContext {
    browser: Browser;
    example: BehaviorExample;
    spec: Record<string, any>;
    // 今のビルドの頁 (file://)
    current: string;
    size: Size;
}

const frames = (page: Page, n: number): Promise<void> =>
    page.evaluate(
        (count) =>
            new Promise<void>((done) => {
                let left = count;
                const step = (): void => (--left <= 0 ? done() : void requestAnimationFrame(step));
                requestAnimationFrame(step);
            }),
        n,
    );

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// ---- 頁の中の部品 (tools/examples-behavior.ts の installHelpers と同じ。頁を読み直すと消えるので、読むたびに入れる) ----

function installHelpers(): void {
    const w = window as any;
    const v = w.markdagStandalone.view;
    const viewport = document.querySelector('.mdag-viewport') as HTMLElement;
    const root = document.querySelector('.markdag') as HTMLElement;
    const blank = (): { x: number; y: number } => {
        for (let i = 0; i < 400; i += 1) {
            const x = 100 + ((i * 97) % 1400);
            const y = 100 + ((i * 53) % 700);
            if (document.elementFromPoint(x, y) === viewport) return { x, y };
        }
        return { x: 5, y: 5 };
    };
    const mouse = (type: string, p: { x: number; y: number }, target: EventTarget = viewport): void => {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, button: 0, buttons: type === 'mouseup' ? 0 : 1 }));
    };
    w.__ex = {
        v,
        root,
        blank,
        pressAt: null as null | { x: number; y: number },
        press(p?: { x: number; y: number }) {
            const at = p ?? blank();
            this.pressAt = at;
            // 押下は、その点にある要素に送る (図は、押した要素が箱かを見て、ドラッグを始めるかを決める)
            const target = document.elementFromPoint(at.x, at.y) ?? viewport;
            target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: at.x, clientY: at.y }));
            mouse('mousedown', at, target);
        },
        move(dx: number, dy: number) {
            const at = this.pressAt ?? blank();
            const next = { x: at.x + dx, y: at.y + dy };
            this.pressAt = next;
            mouse('mousemove', next, window);
        },
        release() {
            const at = this.pressAt ?? blank();
            mouse('mouseup', at, window);
            this.pressAt = null;
        },
        wheel(deltaY: number, ctrlKey = false, p = { x: 800, y: 448 }) {
            viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, deltaY, deltaMode: 0, ctrlKey }));
        },
        lod(): boolean {
            return root.hasAttribute('data-lod');
        },
        state() {
            const pan = document.querySelector('.mdag-pan') as HTMLElement | null;
            const canvas = document.querySelector('.mdag-canvas') as HTMLElement;
            const popover = document.querySelector('.mdag-popover') as HTMLElement | null;
            return {
                transform: v.getTransform(),
                pan: pan ? pan.style.transform : null,
                canvas: canvas.style.transform,
                lod: root.hasAttribute('data-lod'),
                popover: popover ? getComputedStyle(popover).display !== 'none' && popover.childElementCount > 0 && !popover.hidden : false,
                folded: v.getFolded().length,
                dark: root.classList.contains('markdag-dark'),
                dpr: window.devicePixelRatio,
            };
        },
    };
}

const readState = (page: Page): Promise<ViewState> => page.evaluate(() => (window as any).__ex.state());

async function load(page: Page, url: string): Promise<void> {
    await page.goto(url);
    await page.waitForFunction(() => Boolean((window as any).markdagStandalone?.view), null, { timeout: WAIT });
    await page.evaluate(() => (window as any).markdagStandalone.view.setOptions({ animate: false }));
}

// 例を書き起こした道具の openPage と同じ: 開いて、配置の動きを切り、3 コマ待って、部品を入れる
async function openPage(browser: Browser, url: string, size: Size): Promise<Opened> {
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.deviceScaleFactor });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await load(page, url);
    await frames(page, 3);
    await page.evaluate(installHelpers);
    return { page, errors };
}

// translate(Apx, Bpx) と translate(Apx, Bpx) scale(k) を数にする
function parseTranslate(text: string | null): { x: number; y: number; k: number | null } | null {
    if (!text) return null;
    const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)(?: scale\(([-\d.e]+)\))?/.exec(text);
    return m ? { x: Number(m[1]), y: Number(m[2]), k: m[3] === undefined ? null : Number(m[3]) } : null;
}

const onGrid = (n: number, ratio: number): boolean => Math.abs(n * ratio - Math.round(n * ratio)) < 1e-9;

// 外の層が画素の格子 (1 / ratio の刻み) にあり、外と内を合わせた移動が Math.fround(公開の移動) と同じか (道具の layerCheck と同じ。ratio の既定は頁の devicePixelRatio)
function layerCheck(state: ViewState, ratio = state.dpr): { outerOnGrid: boolean; sumMatchesFround: boolean; scaleMatches: boolean } | null {
    const pan = parseTranslate(state.pan);
    const canvas = parseTranslate(state.canvas);
    if (!pan || !canvas) return null;
    return {
        outerOnGrid: onGrid(pan.x, ratio) && onGrid(pan.y, ratio),
        sumMatchesFround: Math.abs(pan.x + canvas.x - Math.fround(state.transform.x)) < 1e-6 && Math.abs(pan.y + canvas.y - Math.fround(state.transform.y)) < 1e-6,
        scaleMatches: canvas.k === state.transform.k,
    };
}

const pageErrors = (label: string, errors: string[]): string[] => errors.map((error) => `${label} の頁の誤り: ${error}`);

async function withPage(browser: Browser, url: string, size: Size, label: string, run: (page: Page) => Promise<string[]>): Promise<string[]> {
    const { page, errors } = await openPage(browser, url, size);
    try {
        const problems = await run(page);
        return [...problems, ...pageErrors(label, errors)];
    } finally {
        await page.context().close();
    }
}

// ---- 1 つずつの例 (tools/examples-behavior.ts の focused と同じ手順) ----

async function domShape({ browser, spec, current, size }: RunContext): Promise<string[]> {
    return withPage(browser, current, size, '今のビルド', async (page) => {
        const actual = await page.evaluate(() => {
            const vp = document.querySelector('.mdag-viewport') as HTMLElement;
            const pan = document.querySelector('.mdag-pan');
            const canvas = document.querySelector('.mdag-canvas') as HTMLElement;
            const ground = document.querySelector('.mdag-ground');
            const root = document.querySelector('.markdag') as HTMLElement;
            return {
                viewportChildren: [...vp.children].map((e) => e.getAttribute('class')),
                panChildren: pan ? [...pan.children].map((e) => e.getAttribute('class')) : null,
                canvasChildren: [...canvas.children].map((e) => e.getAttribute('class')),
                panWillChange: pan ? getComputedStyle(pan).willChange : null,
                canvasCursor: getComputedStyle(canvas).cursor,
                viewportCursor: getComputedStyle(vp).cursor,
                groundBackground: ground ? getComputedStyle(ground).backgroundColor : null,
                groundPointerEvents: ground ? getComputedStyle(ground).pointerEvents : null,
                rootBackground: getComputedStyle(root).getPropertyValue('--markdag-bg').trim(),
            };
        });
        return compareValue('expect', spec.expect, actual);
    });
}

async function layerSplit({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['外の層', '合わせた移動', '倍率', '値'], 'expect');
    const grid = Number(readText('外の層', expected.外の層, /^translate の px が 1\/(\d+) の倍数$/)[1]);
    readText('合わせた移動', expected.合わせた移動, /^Math\.fround\(getTransform\(\)\.x \/ y\) と同じ$/);
    readText('倍率', expected.倍率, /^内の層の scale が getTransform\(\)\.k と同じ$/);
    if (grid !== size.deviceScaleFactor) problems.push(`外の層の格子 1/${grid} が、頁の deviceScaleFactor ${size.deviceScaleFactor} と合わない`);
    problems.push(...unknownKeys(expected.値, ['setTransform', 'panByFraction'], 'expect.値'));
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const out: string[] = [];
            await page.evaluate(() => (window as any).__ex.v.setTransform({ x: 48.3, y: 556.17, k: 0.0767 }));
            await frames(page, 2);
            const steps: Record<string, ViewState> = { setTransform: await readState(page) };
            await page.evaluate(() => {
                const v = (window as any).__ex.v;
                v.setTransform({ x: 20, y: 540, k: 0.15 });
                for (let i = 0; i < 10; i += 1) v.panBy(0.37, -0.81);
            });
            await frames(page, 2);
            steps.panByFraction = await readState(page);
            for (const [name, state] of Object.entries(steps)) {
                if (state.dpr !== grid) out.push(`${name}: 頁の devicePixelRatio が ${state.dpr}`);
                out.push(...compareValue(`値.${name}`, expected.値?.[name], { pan: state.pan, canvas: state.canvas }));
                const check = layerCheck(state, grid);
                if (!check) out.push(`${name}: 外と内の層の transform を読めない: ${JSON.stringify([state.pan, state.canvas])}`);
                else {
                    if (!check.outerOnGrid) out.push(`${name}: 外の層 ${state.pan} が 1/${grid} の格子にない`);
                    if (!check.sumMatchesFround) out.push(`${name}: 外と内を合わせた移動が Math.fround(${state.transform.x}, ${state.transform.y}) と違う (${state.pan} + ${state.canvas})`);
                    if (!check.scaleMatches) out.push(`${name}: 内の層の倍率 (${state.canvas}) が getTransform().k ${state.transform.k} と違う`);
                }
            }
            return out;
        })),
    ];
}

async function apiLimits({ browser, spec, current, size }: RunContext): Promise<string[]> {
    return withPage(browser, current, size, '今のビルド', async (page) => {
        const actual = await page.evaluate(() => {
            const v = (window as any).__ex.v;
            v.fit();
            const fit = v.getTransform();
            v.zoomBy(1000, { x: 800, y: 448 });
            const max = v.getTransform();
            v.zoomBy(1e-6, { x: 800, y: 448 });
            const min = v.getTransform();
            v.setTransform({ x: 20, y: 540, k: 0.15 });
            for (let i = 0; i < 10; i += 1) v.panBy(0.37, -0.81);
            const panned = v.getTransform();
            return { fit, max, min, panned };
        });
        return compareValue('expect', spec.expect, actual);
    });
}

async function apiSequence({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['値と順序', 'baseline'], 'expect');
    readText('値と順序', expected.値と順序, /^0\.13\.0 と同じ \(下の 0\.13\.0 の値\)$/);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            await page.evaluate(() => {
                const w = window as any;
                w.__log = [];
                w.__ex.v.addHooks({ onTransform: (t: Transform, byUser: boolean) => w.__log.push({ ...t, byUser }) });
            });
            const after: unknown[] = [];
            for (const step of ['fit', 'setTransform', 'panBy', 'zoomBy', 'focusNode', 'wheel', 'drag', 'ensureVisible', 'fitAgain']) {
                await page.evaluate(
                    ([name, focus]) => {
                        const ex = (window as any).__ex;
                        const v = ex.v;
                        if (name === 'fit' || name === 'fitAgain') v.fit();
                        if (name === 'setTransform') v.setTransform({ x: 20, y: 540, k: 0.15 });
                        if (name === 'panBy') v.panBy(13.7, -4.2);
                        if (name === 'zoomBy') v.zoomBy(1.5, { x: 800, y: 448 });
                        if (name === 'focusNode') v.focusNode(focus, 1);
                        if (name === 'wheel') for (let i = 0; i < 3; i += 1) ex.wheel(-16);
                        if (name === 'drag') {
                            ex.press();
                            for (let i = 0; i < 5; i += 1) ex.move(10 * (i + 1), 6 * (i + 1));
                            ex.release();
                        }
                        if (name === 'ensureVisible') v.ensureVisible(1);
                    },
                    [step, FOCUS_NODE] as const,
                );
                await frames(page, 2);
                after.push({ step, transform: await page.evaluate(() => (window as any).__ex.v.getTransform()) });
            }
            const onTransform = await page.evaluate(() => (window as any).__log);
            return compareValue('baseline (0.13.0 の値)', expected.baseline, { after, onTransform });
        })),
    ];
}

// 閲覧 / GUI 編集のモードで fit してホイールを 1 コマごとに 10 回送り、最後のホイールから data-lod が外れるまでの時刻を頁の中で取る
async function lodSettle({ browser, example, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const mode = spec.conditions?.interaction;
    if (mode !== 'view' && mode !== 'edit') return [`conditions.interaction が view か edit でない: ${JSON.stringify(mode)}`];
    const problems = unknownKeys(expected, ['ホイールの間', '外れる時刻', '400ms 後'], 'expect');
    const wheels = Number(readText('conditions.steps', spec.conditions?.steps?.[1], /^ホイール (\d+) 回 \(deltaY ±8、1 コマごと\)$/)[1]);
    const lodWheels = Number(readText('ホイールの間', expected.ホイールの間, /^(\d+) 回とも data-lod あり$/)[1]);
    if (lodWheels !== wheels) problems.push(`ホイールの間: 期待の ${lodWheels} 回と、手順のホイールの ${wheels} 回が違う`);
    const settle = readText('外れる時刻', expected.外れる時刻, /^最後のホイールから (\d+〜\d+ms)$/);
    readText('400ms 後', expected['400ms 後'], /^data-lod なし$/);
    const range = rangeOf('外れる時刻', settle[1]);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const r = await page.evaluate(
                async ({ mode, wheels }) => {
                    const ex = (window as any).__ex;
                    ex.v.setOptions({ interaction: mode });
                    ex.v.fit();
                    let removedAt = 0;
                    const observer = new MutationObserver(() => {
                        if (!ex.lod() && removedAt === 0) removedAt = performance.now();
                    });
                    observer.observe(ex.root, { attributes: true, attributeFilter: ['data-lod'] });
                    const during: boolean[] = [];
                    let last = 0;
                    // 最後のホイールと同じ時に 200ms のタイマーを掛け、頁のタイマーの遅れを残す (外れる時刻が幅を外れたときの見分けに使う)
                    let probeLate = -1;
                    for (let i = 0; i < wheels; i += 1) {
                        ex.wheel(i % 2 === 0 ? -8 : 8);
                        last = performance.now();
                        if (i === wheels - 1) {
                            const set = last;
                            setTimeout(() => (probeLate = performance.now() - set - 200), 200);
                        }
                        await new Promise((r) => requestAnimationFrame(r));
                        during.push(ex.lod());
                    }
                    await new Promise((r) => setTimeout(r, 400));
                    observer.disconnect();
                    return {
                        interaction: ex.root.dataset.interaction ?? 'view',
                        during,
                        removedAfterLastWheelMs: removedAt === 0 ? null : Math.round(removedAt - last),
                        lodAfter400: ex.lod(),
                        probeLateMs: Math.round(probeLate * 10) / 10,
                    };
                },
                { mode, wheels },
            );
            console.log(`${example.id}: 最後のホイールから ${r.removedAfterLastWheelMs}ms で外れた (同じ時に掛けた 200ms のタイマーの遅れ ${r.probeLateMs}ms)`);
            const out: string[] = [];
            if (r.interaction !== mode) out.push(`頁の操作のモードが ${r.interaction} (手順は ${mode})`);
            if (r.during.filter(Boolean).length !== lodWheels) out.push(`ホイールの間: ${lodWheels} 回とも data-lod ありのはず、実際 ${JSON.stringify(r.during)}`);
            if (r.removedAfterLastWheelMs === null) out.push('外れる時刻: 400ms 待っても data-lod が外れない');
            else out.push(...inRange('外れる時刻 (最後のホイールから ms)', range, r.removedAfterLastWheelMs, `同じ時に掛けた 200ms のタイマーの遅れ ${r.probeLateMs}ms`));
            if (r.lodAfter400) out.push('400ms 後: data-lod が付いたまま');
            return out;
        })),
    ];
}

async function lodCalls({ browser, example, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const flags = ['setTransformSmall', 'fit', 'focusNodeSmall', 'zoomBy', 'panAt100', 'panAt160', 'zoomByAtScale1'];
    const problems = unknownKeys(expected, [...flags, 'offAfterZoomByMs'], 'expect');
    const range = rangeOf('offAfterZoomByMs', expected.offAfterZoomByMs);
    readText('offAfterZoomByMs', expected.offAfterZoomByMs, /^\d+〜\d+ \(パンでは延びない\)$/);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const r = await page.evaluate(async (focus) => {
                const ex = (window as any).__ex;
                const v = ex.v;
                const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
                const r: Record<string, any> = {};
                v.fit();
                v.setTransform({ x: 20, y: 540, k: 0.1 });
                r.setTransformSmall = ex.lod();
                v.fit();
                r.fit = ex.lod();
                v.focusNode(focus, 0.1);
                r.focusNodeSmall = ex.lod();
                await wait(300);
                v.fit();
                let removedAt = 0;
                const observer = new MutationObserver(() => {
                    if (!ex.lod() && removedAt === 0) removedAt = performance.now();
                });
                observer.observe(ex.root, { attributes: true, attributeFilter: ['data-lod'] });
                const t0 = performance.now();
                v.zoomBy(0.95, { x: 800, y: 448 });
                r.zoomBy = ex.lod();
                await wait(100);
                v.panBy(30, 0);
                r.panAt100 = ex.lod();
                const pan100 = performance.now() - t0;
                await wait(60);
                v.panBy(30, 0);
                r.panAt160 = ex.lod();
                const pan160 = performance.now() - t0;
                while (ex.lod() && performance.now() - t0 < 1000) await new Promise((res) => requestAnimationFrame(res));
                observer.disconnect();
                r.offAfterZoomByMs = removedAt === 0 ? null : Math.round(removedAt - t0);
                v.setTransform({ x: 20, y: 540, k: 1 });
                v.zoomBy(0.95, { x: 800, y: 448 });
                r.zoomByAtScale1 = ex.lod();
                r.readAt = { pan100: Math.round(pan100), pan160: Math.round(pan160) };
                return r;
            }, FOCUS_NODE);
            const note = `パンを送った時刻 zoomBy から ${r.readAt.pan100}ms と ${r.readAt.pan160}ms`;
            console.log(`${example.id}: zoomBy から ${r.offAfterZoomByMs}ms で外れた (${note})`);
            const out: string[] = [];
            for (const flag of flags) out.push(...compareValue(flag, expected[flag], r[flag]).map((line) => (flag.startsWith('panAt') ? `${line} (${note})` : line)));
            if (r.offAfterZoomByMs === null) out.push('offAfterZoomByMs: 1000ms 待っても data-lod が外れない');
            else out.push(...inRange('offAfterZoomByMs', range, r.offAfterZoomByMs, note));
            return out;
        })),
    ];
}

async function lodHysteresis({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['steps'], 'expect');
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const steps = await page.evaluate(() => {
                const ex = (window as any).__ex;
                const v = ex.v;
                const out: Array<{ step: string; lod: boolean }> = [];
                const note = (step: string) => out.push({ step, lod: ex.lod() });
                v.setTransform({ x: 20, y: 195, k: 0.33 });
                v.zoomBy(1.01, { x: 800, y: 448 });
                note('使っていないとき 8.6 画素へ寄せる');
                v.setTransform({ x: 20, y: 195, k: 0.3 });
                v.zoomBy(1.01, { x: 800, y: 448 });
                note('7.9 画素へ寄せる');
                v.zoomBy(1.1, { x: 800, y: 448 });
                note('使っている間に 8.7 画素へ寄せる');
                v.zoomBy(1.1, { x: 800, y: 448 });
                note('9 画素を超えて寄せる');
                return out;
            });
            return compareValue('steps', expected.steps, steps);
        })),
    ];
}

async function lodHides({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const exact = ['lod', 'boxSizeSame', 'contentVisibility', 'bandsVisibility', 'idVisibility', 'bandsDiffer', 'afterDestroy'];
    const problems = unknownKeys(expected, [...exact, 'contentRects'], 'expect');
    const minRects = atLeastOf('contentRects', expected.contentRects);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const r = await page.evaluate(() => {
                const ex = (window as any).__ex;
                const v = ex.v;
                v.fit();
                const box = document.querySelector('.mdag-node:not([style*="display: none"]) .mdag-box') as HTMLElement;
                const content = box.querySelector('.mdag-content') as HTMLElement;
                const before = { width: box.offsetWidth, height: box.offsetHeight };
                v.zoomBy(0.95, { x: 800, y: 448 });
                const bands = document.querySelector('.mdag-bands') as HTMLElement | null;
                const id = document.querySelector('.mdag-id');
                const out: Record<string, any> = {
                    lod: ex.lod(),
                    boxSizeSame: box.offsetWidth === before.width && box.offsetHeight === before.height,
                    contentVisibility: getComputedStyle(content).visibility,
                    contentRects: content.getClientRects().length,
                    bandsVisibility: bands ? getComputedStyle(bands).visibility : null,
                    idVisibility: id ? getComputedStyle(id).visibility : null,
                };
                const lightBand = getComputedStyle(box, '::before').backgroundImage;
                v.setOptions({ theme: 'dark' });
                const darkBand = getComputedStyle(box, '::before').backgroundImage;
                out.bandsDiffer = darkBand.startsWith('url(') && darkBand !== lightBand;
                const root = ex.root as HTMLElement;
                v.destroy();
                out.afterDestroy = root.hasAttribute('data-lod');
                return out;
            });
            const out: string[] = [];
            for (const key of exact) out.push(...compareValue(key, expected[key], r[key]));
            if (!(r.contentRects >= minRects)) out.push(`contentRects: 期待 ${minRects} 以上、実際 ${r.contentRects}`);
            return out;
        })),
    ];
}

// 枝の開閉の配置の動き (350ms) の途中でドラッグし、動きのあとのノードの位置と表示位置を読む
async function asyncDragDuringFold({ browser, spec, current, size }: RunContext): Promise<string[]> {
    return withPage(browser, current, size, '今のビルド', async (page) => {
        const actual = await page.evaluate(async (node) => {
            const ex = (window as any).__ex;
            const v = ex.v;
            v.setTransform({ x: 20, y: 540, k: 0.15 });
            v.setOptions({ animate: true });
            v.setFolded([node]);
            await new Promise((r) => setTimeout(r, 60));
            ex.press();
            for (let i = 0; i < 6; i += 1) {
                ex.move(15 * (i + 1), 5 * (i + 1));
                await new Promise((r) => requestAnimationFrame(r));
            }
            ex.release();
            await new Promise((r) => setTimeout(r, 600));
            const rects = v.nodeRects([1, 2, 3, node]) as Map<number, { x: number; y: number }>;
            return {
                transform: v.getTransform(),
                folded: v.getFolded(),
                rects: Object.fromEntries([...rects.entries()].map(([id, r]) => [id, [Math.round(r.x * 1000) / 1000, Math.round(r.y * 1000) / 1000]])),
            };
        }, FOLD_NODE);
        return compareValue('expect (0.13.0 の値)', spec.expect, actual);
    });
}

// LoD を使っている間 (zoomBy から 50ms) に同じ文書を差し替え、差し替えた直後の LoD と、外れる時刻と、表示位置を頁の中で読む
async function asyncReplaceDuringLod({ browser, example, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['差し替えた直後', '外れる時刻', '表示位置'], 'expect');
    readText('差し替えた直後', expected.差し替えた直後, /^LoD は付いたまま \(新しい文書の箱も代わりの絵\)$/);
    const settle = Number(readText('外れる時刻', expected.外れる時刻, /^最後の zoomBy から止まったと見なす待ち \((\d+)ms\) のあと$/)[1]);
    readText('表示位置', expected.表示位置, /^差し替えで変わらない$/);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const r = await page.evaluate(async () => {
                const ex = (window as any).__ex;
                const v = ex.v;
                v.fit();
                let removedAt = 0;
                const observer = new MutationObserver(() => {
                    if (!ex.lod() && removedAt === 0) removedAt = performance.now();
                });
                observer.observe(ex.root, { attributes: true, attributeFilter: ['data-lod'] });
                const t0 = performance.now();
                v.zoomBy(0.95, { x: 800, y: 448 });
                const lodAfterZoomBy = ex.lod();
                await new Promise((r) => setTimeout(r, 50));
                const before = v.getTransform();
                const replacedAt = performance.now() - t0;
                const d = v.getDocument();
                v.setDocument(d.parsed, d.model, false);
                const right = ex.lod();
                // 差し替えで作り直した箱の中身が、代わりの絵 (中身を隠す) になっているか
                const content = document.querySelector('.mdag-node:not([style*="display: none"]) .mdag-box .mdag-content');
                const contentVisibility = content ? getComputedStyle(content).visibility : null;
                const after = v.getTransform();
                while (ex.lod() && performance.now() - t0 < 1000) await new Promise((res) => requestAnimationFrame(res));
                observer.disconnect();
                return { lodAfterZoomBy, right, contentVisibility, before, after, replacedAt, removedAfterZoomByMs: removedAt === 0 ? null : removedAt - t0 };
            });
            console.log(`${example.id}: zoomBy から ${Math.round(r.replacedAt)}ms で差し替え、${r.removedAfterZoomByMs === null ? '外れない' : `${Math.round(r.removedAfterZoomByMs)}ms で外れた`}`);
            const out: string[] = [];
            if (!r.lodAfterZoomBy) out.push('手順: zoomBy のあとに data-lod が付いていない (LoD を使っている間に差し替えられない)');
            if (!r.right) out.push('差し替えた直後: data-lod が外れた');
            if (r.contentVisibility !== 'hidden') out.push(`差し替えた直後: 新しい文書の箱の中身が隠れていない (visibility ${r.contentVisibility})`);
            // 外れるのは zoomBy の待ちが切れたとき: zoomBy から settle ms より前には外れず、差し替えから掛け直した待ちが切れる時刻より前に外れる
            if (r.removedAfterZoomByMs === null) out.push('外れる時刻: 1000ms 待っても data-lod が外れない');
            else if (r.removedAfterZoomByMs < settle || r.removedAfterZoomByMs >= r.replacedAt + settle) {
                out.push(`外れる時刻: zoomBy から ${settle}ms の待ちで外れるはず (${settle}ms 以上、差し替え ${Math.round(r.replacedAt)}ms + ${settle}ms より前)、実際 zoomBy から ${Math.round(r.removedAfterZoomByMs * 10) / 10}ms`);
            }
            out.push(...compareValue('表示位置 (差し替えの前とあと)', r.before, r.after));
            return out;
        })),
    ];
}

// deviceScaleFactor 2 で置いたあと CDP で 1 に変え、書き直すまでの外の層を読む
async function dprChange({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['変わった直後', '次に表示位置を書いたあと'], 'expect');
    readText('変わった直後', expected.変わった直後, /^外の層は前の倍率の格子のまま \(新しい倍率の格子から外れてよい\)。getTransform の値は変わらない$/);
    readText('次に表示位置を書いたあと', expected.次に表示位置を書いたあと, /^外の層は新しい倍率の格子に乗る。外と内を合わせた移動は Math\.fround\(x\) と同じ$/);
    readText('conditions.steps', spec.conditions?.steps?.[1], /^CDP の Emulation\.setDeviceMetricsOverride で 1 に変える$/);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            const out: string[] = [];
            await page.evaluate(() => (window as any).__ex.v.setTransform({ x: 48.3, y: 556.17, k: 0.0767 }));
            await frames(page, 2);
            const before = await readState(page);
            const cdp = await page.context().newCDPSession(page);
            await cdp.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
            await frames(page, 3);
            const changed = await readState(page);
            await page.evaluate(() => (window as any).__ex.v.panBy(0, 0));
            await frames(page, 2);
            const rewritten = await readState(page);
            if (before.dpr !== size.deviceScaleFactor || changed.dpr !== 1) out.push(`手順: 頁の devicePixelRatio が ${before.dpr} → ${changed.dpr} (${size.deviceScaleFactor} → 1 のはず)`);
            const beforeCheck = layerCheck(before);
            if (!beforeCheck?.outerOnGrid) out.push(`変える前: 外の層 ${before.pan} が 1/${before.dpr} の格子にない`);
            if (changed.pan !== before.pan || !onGrid(parseTranslate(changed.pan)?.x ?? Number.NaN, before.dpr) || !onGrid(parseTranslate(changed.pan)?.y ?? Number.NaN, before.dpr)) {
                out.push(`変わった直後: 外の層が前の倍率の格子のまま (${before.pan}) のはず、実際 ${changed.pan}`);
            }
            out.push(...compareValue('変わった直後の getTransform', before.transform, changed.transform));
            const rewrittenCheck = layerCheck(rewritten);
            if (!rewrittenCheck?.outerOnGrid) out.push(`次に表示位置を書いたあと: 外の層 ${rewritten.pan} が 1/${rewritten.dpr} の格子にない`);
            if (!rewrittenCheck?.sumMatchesFround) out.push(`次に表示位置を書いたあと: 外と内を合わせた移動が Math.fround と違う (${rewritten.pan} + ${rewritten.canvas}、${JSON.stringify(rewritten.transform)})`);
            return out;
        })),
    ];
}

// ページの領域を変え、表示位置と外と内の層の transform を前とあとで比べる
async function resize({ browser, spec, current, size }: RunContext): Promise<string[]> {
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['same'], 'expect');
    const to = readText('conditions.steps', spec.conditions?.steps?.[1], /^ページの領域を (\d+) x (\d+) に$/);
    return [
        ...problems,
        ...(await withPage(browser, current, size, '今のビルド', async (page) => {
            await page.evaluate(() => (window as any).__ex.v.setTransform({ x: 20, y: 540, k: 0.15 }));
            await frames(page, 2);
            const before = await readState(page);
            await page.setViewportSize({ width: Number(to[1]), height: Number(to[2]) });
            await frames(page, 4);
            const after = await readState(page);
            const same = JSON.stringify([before.transform, before.pan, before.canvas]) === JSON.stringify([after.transform, after.pan, after.canvas]);
            return compareValue('same', expected.same, same).map((line) => `${line} (前 ${JSON.stringify([before.transform, before.pan, before.canvas])}、あと ${JSON.stringify([after.transform, after.pan, after.canvas])})`);
        })),
    ];
}

// 閲覧と GUI 編集のモードで、箱そのものが当たる点と文字の中心を押して (40, 20) 動かし、図が動いたかを読む
async function pressOnBox({ browser, spec, current, size }: RunContext): Promise<string[]> {
    return withPage(browser, current, size, '今のビルド', async (page) => {
        const actual = await page.evaluate(() => {
            const ex = (window as any).__ex;
            const v = ex.v;
            const run = (mode: string) => {
                v.setOptions({ interaction: mode });
                v.setTransform({ x: 20, y: 540, k: 0.15 });
                // 箱の中で、文字 (.mdag-content) ではなく箱そのものが当たる点 (文字の上の押下は、文字を選べるようどちらのモードでもパンしない)
                let p: { x: number; y: number } | null = null;
                for (const b of document.querySelectorAll('.mdag-box')) {
                    const r = (b as HTMLElement).getBoundingClientRect();
                    if (r.width < 20 || r.left < 50 || r.top < 50 || r.right > 1500 || r.bottom > 800) continue;
                    for (let y = Math.ceil(r.top); y < r.bottom && !p; y += 1) {
                        for (let x = Math.ceil(r.left); x < r.right && !p; x += 1) if (document.elementFromPoint(x, y) === b) p = { x, y };
                    }
                    if (p) break;
                }
                if (!p) return { moved: null, point: null };
                const before = v.getTransform();
                ex.press(p);
                ex.move(40, 20);
                ex.release();
                const after = v.getTransform();
                return { moved: before.x !== after.x || before.y !== after.y, point: p };
            };
            const text = (mode: string) => {
                v.setOptions({ interaction: mode });
                v.setTransform({ x: 20, y: 540, k: 0.15 });
                const c = [...document.querySelectorAll('.mdag-content')].find((e) => {
                    const r = (e as HTMLElement).getBoundingClientRect();
                    return r.width > 20 && r.left > 50 && r.top > 50 && r.right < 1500 && r.bottom < 800;
                }) as HTMLElement;
                const r = c.getBoundingClientRect();
                const q = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
                const before = v.getTransform();
                ex.press(q);
                ex.move(40, 20);
                ex.release();
                const after = v.getTransform();
                return { moved: before.x !== after.x || before.y !== after.y };
            };
            return { boxView: run('view'), boxEdit: run('edit'), textView: text('view'), textEdit: text('edit') };
        });
        return compareValue('expect (0.13.0 の値)', spec.expect, actual);
    });
}

// ---- cursor-hit: 当たり判定とカーソル (tools/cursor.ts と同じ手順を chromium で回す) ----

interface CursorScan {
    columns: number;
    rows: number;
    table: Array<[string, string]>;
    cells: number[];
    viewportActive: boolean;
    at: { x: number; y: number; path: string; cursor: string; active: boolean } | null;
}

type TargetKind = 'blank' | 'content' | 'details' | 'task' | 'note' | 'edge' | 'fold' | 'frame' | 'legend';
type Target = { kind: TargetKind; found: true; x: number; y: number } | { kind: TargetKind; found: false; reason: string };

// ページの領域を step px 刻みで全部の点を指し、マウスの下の要素の道筋 (図の root から、タグ、クラス、data-id / data-key / data-group、兄弟の中の順) とカーソルを集める
function scanInPage({ step, at }: { step: number; at: { x: number; y: number } | null }): CursorScan {
    const root = document.querySelector('.markdag');
    const seg = (e: Element): string => {
        let s = e.tagName.toLowerCase();
        if (e.classList.length) s += `.${[...e.classList].join('.')}`;
        for (const a of ['data-id', 'data-key', 'data-group']) if (e.hasAttribute(a)) s += `[${a}=${e.getAttribute(a)}]`;
        const p = e.parentElement;
        if (p) s += `:${[...p.children].indexOf(e) + 1}`;
        return s;
    };
    const describe = (el: Element | null): string => {
        if (!el) return '(none)';
        const parts: string[] = [];
        for (let e: Element | null = el; e; e = e.parentElement) {
            parts.push(seg(e));
            if (e === root) break;
        }
        if (!root || !root.contains(el)) parts.push('(outside)');
        return parts.reverse().join('>');
    };
    const cursorOf = (el: Element | null): string => (el ? getComputedStyle(el).cursor : '(none)');
    const columns = Math.ceil(window.innerWidth / step);
    const rows = Math.ceil(window.innerHeight / step);
    const keys = new Map<string, number>();
    const table: Array<[string, string]> = [];
    const cells: number[] = [];
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
            const el = document.elementFromPoint(column * step, row * step);
            const path = describe(el);
            const cursor = cursorOf(el);
            const key = `${path}\u0001${cursor}`;
            let index = keys.get(key);
            if (index === undefined) {
                index = table.length;
                keys.set(key, index);
                table.push([path, cursor]);
            }
            cells.push(index);
        }
    }
    const hit = at ? document.elementFromPoint(at.x, at.y) : null;
    return {
        columns,
        rows,
        table,
        cells,
        viewportActive: document.querySelector('.mdag-viewport')!.matches(':active'),
        at: at ? { x: at.x, y: at.y, path: describe(hit), cursor: cursorOf(hit), active: !!hit && hit.matches(':active') } : null,
    };
}

// 押す点を種類ごとに探す。要素の上の候補の点のうち、elementFromPoint がその要素 (かその中) を返す点で、ページの中央にいちばん近いもの (ページの端から margin の内側だけ)
function targetsInPage(margin: number): Target[] {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const cx = width / 2;
    const cy = height / 2;
    const viewport = document.querySelector('.mdag-viewport');
    type P = { x: number; y: number };
    const inside = (p: P): boolean => p.x >= margin && p.x <= width - margin && p.y >= margin && p.y <= height - margin;
    const rectPoints = (el: Element): P[] => {
        const r = el.getBoundingClientRect();
        const out: P[] = [];
        for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) for (const fy of [0.5, 0.3, 0.7]) out.push({ x: Math.round(r.left + r.width * fx), y: Math.round(r.top + r.height * fy) });
        return out;
    };
    const edgePoints = (el: Element): P[] => {
        const r = el.getBoundingClientRect();
        const out: P[] = [];
        for (const f of [0.5, 0.25, 0.75]) out.push({ x: Math.round(r.left), y: Math.round(r.top + r.height * f) }, { x: Math.round(r.left + r.width * f), y: Math.round(r.top) });
        return out;
    };
    // svg の層は図の層の原点に置いた 1px 四方なので、道筋の上の点は (層の左上 + 点 x 倍率) に描かれる。細い線に当たるよう、整数の点を 4 方向に丸めて試す
    const view = (window as any).markdagStandalone?.view;
    const k = view ? view.getTransform().k : 1;
    const pathPoints = (el: Element): P[] => {
        const out: P[] = [];
        const path = el as SVGPathElement;
        const svg = path.ownerSVGElement;
        const length = path.getTotalLength();
        if (!svg || !(length > 0)) return out;
        const o = svg.getBoundingClientRect();
        for (let i = 1; i < 20; i += 1) {
            const p = path.getPointAtLength((length * i) / 20);
            const x = o.left + p.x * k;
            const y = o.top + p.y * k;
            out.push({ x: Math.round(x), y: Math.round(y) }, { x: Math.floor(x), y: Math.floor(y) }, { x: Math.ceil(x), y: Math.ceil(y) }, { x: Math.floor(x), y: Math.ceil(y) }, { x: Math.ceil(x), y: Math.floor(y) });
        }
        return out;
    };
    const pick = (kind: TargetKind, selector: string, pointsOf: (el: Element) => P[], accept?: (hit: Element) => boolean): Target => {
        let best: { d: number; p: P } | null = null;
        for (const el of document.querySelectorAll(selector)) {
            for (const p of pointsOf(el)) {
                if (!inside(p)) continue;
                const hit = document.elementFromPoint(p.x, p.y);
                if (!hit || !(hit === el || el.contains(hit)) || (accept && !accept(hit))) continue;
                const d = Math.hypot(p.x - cx, p.y - cy);
                if (!best || d < best.d) best = { d, p };
            }
        }
        return best ? { kind, found: true, x: best.p.x, y: best.p.y } : { kind, found: false, reason: `${selector} の上で、要素が当たる点がページの中にない` };
    };
    let blank: P | null = null;
    for (let r = 0; r < Math.max(width, height) && !blank; r += 10) {
        for (let a = 0; a < 360 && !blank; a += 15) {
            const p = { x: Math.round(cx + r * Math.cos((a * Math.PI) / 180)), y: Math.round(cy + r * Math.sin((a * Math.PI) / 180)) };
            if (inside(p) && document.elementFromPoint(p.x, p.y) === viewport) blank = p;
        }
    }
    const inBox = (hit: Element): boolean => !!hit.closest('.mdag-box');
    return [
        blank ? { kind: 'blank', found: true, x: blank.x, y: blank.y } : { kind: 'blank', found: false, reason: 'ビューポートが当たる点がない' },
        pick('content', '.mdag-node:not([data-task]):not([data-dimmed]) .mdag-content', rectPoints, inBox),
        pick('details', '.mdag-node:not([data-dimmed]) .mdag-details', rectPoints, inBox),
        pick('task', '.mdag-node[data-task]:not([data-dimmed]) .mdag-content', rectPoints, inBox),
        pick('note', '.mdag-note-mark', rectPoints),
        pick('edge', 'path.mdag-edge-hit', pathPoints),
        pick('fold', '.mdag-fold', rectPoints),
        pick('frame', '.mdag-frame[data-group], .mdag-frame-label[data-group], .mdag-frame-icon[data-group]', (el) => edgePoints(el).concat(rectPoints(el))),
        pick('legend', '.mdag-legend', rectPoints),
    ];
}

// 要素の道筋から、0.13.0 になかった層の分を除く: 外の層 (.mdag-pan) の段と、図の層の子の順 (最初の子に地 .mdag-ground が入って 1 つずれる)。
// 地は押下を受けない (当たり判定に出ない) ので、当たった要素とその祖先の比べはこれで 0.13.0 と同じ形になる
const withoutNewLayers = (path: string): string => path.replace(/div\.mdag-pan:\d+>/g, '').replace(/(div\.mdag-canvas:\d+>)([a-z]+(?:\.[\w-]+)*):\d+/g, '$1$2');

// 0.13.0 と形の違う所。線は形が違うので、どちらかの頁で線に当たる点は比べない。
// 枠は下の余白が 6px 広いので、片方の頁だけで枠の辺に当たり、もう片方では何もない所に当たる点も比べない
const isOnLine = (path: string): boolean => path.includes('path.mdag-edge-hit');
const isOnFrame = (path: string): boolean => /rect\.mdag-frame\b[^>]*$/.test(path);
const isBlank = (path: string): boolean => /div\.mdag-viewport:\d+$/.test(path);
const isReshaped = (a: string, b: string): boolean => isOnLine(a) || isOnLine(b) || (isOnFrame(a) && isBlank(b)) || (isBlank(a) && isOnFrame(b));

function compareScans(a: CursorScan, b: CursorScan): { points: number; different: number; examples: string[] } {
    if (a.columns !== b.columns || a.rows !== b.rows) throw new Error(`比べる 2 つの点の格子が違う (${a.columns}x${a.rows} / ${b.columns}x${b.rows})`);
    let different = 0;
    const examples: string[] = [];
    for (let i = 0; i < a.cells.length; i += 1) {
        const ea = a.table[a.cells[i] ?? -1] ?? ['(missing)', '(missing)'];
        const eb = b.table[b.cells[i] ?? -1] ?? ['(missing)', '(missing)'];
        if (isReshaped(ea[0], eb[0])) continue;
        if (withoutNewLayers(ea[0]) !== withoutNewLayers(eb[0]) || ea[1] !== eb[1]) {
            different += 1;
            if (examples.length < 5) examples.push(`(${(i % a.columns) * 10}, ${Math.floor(i / a.columns) * 10}) 今 ${ea.join(' / ')}、0.13.0 ${eb.join(' / ')}`);
        }
    }
    return { points: a.cells.length, different, examples };
}

// 例の手順の 4 つの組: 計画書と、枠とタスクのある小さな文書を、そのままの頁と zu の上書きの頁で。今のビルドと 0.13.0 で同じ点を比べる
const CURSOR_PAGES = [
    // 計画書の組は join の行を外した写しで比べる (集約点の入らない入力。0.13.0 と配置が同じ。layout-direction の deviations.md F11-28)
    { label: '計画書', document: 'documentNoJoin', conditions: 'sceneConditions', zu: false },
    { label: '計画書 (zu の上書き)', document: 'documentNoJoin', conditions: 'sceneConditions', zu: true },
    { label: '小さな文書', document: 'framesDocument', conditions: 'framesConditions', zu: false },
    { label: '小さな文書 (zu の上書き)', document: 'framesDocument', conditions: 'framesConditions', zu: true },
] as const;

async function cursorHit({ browser, example, spec, size }: RunContext): Promise<string[]> {
    requireInputs('baselinePage', 'documentNoJoin', 'sceneConditions', 'framesDocument', 'framesConditions');
    const expected = spec.expect ?? {};
    const problems = unknownKeys(expected, ['違い'], 'expect');
    const allowed = pointsOf('違い', expected.違い);
    readText(
        'conditions.steps',
        spec.conditions?.steps,
        /^全体の倍率と倍率 1 で 10px 刻みの [\d,]+ 点と、押している間の \d+ 点で、elementFromPoint とその計算されたカーソルを読む \(zu の上書きの頁と、枠とタスクのある小さな文書でも\)$/,
    );
    // 小さな文書の 0.13.0 の頁は、0.13.0 の頁の素材だけを替えて作る。素材の形が 0.13.0 と同じことを、計画書の素材で確かめる
    if (dataBlockOf(await currentPageHtml('document', true)) !== dataBlockOf(baselineHtml())) problems.push('今のビルドで作った計画書の素材が 0.13.0 の頁の素材と違う (素材を替えて 0.13.0 の頁を作れない)');
    const write = (name: string, html: string): string => {
        const file = test.info().outputPath(name);
        writeFileSync(file, html);
        return pathToFileURL(file).href;
    };
    let different = 0;
    let presses = 0;
    for (const pair of CURSOR_PAGES) {
        const current = await currentPageHtml(pair.document);
        // どの組の 0.13.0 の頁も、0.13.0 の頁の素材だけをその組の文書の素材に替えて作る
        const baseline = baselineHtmlWithData(current);
        const name = `${pair.document}${pair.zu ? '-zu' : ''}`;
        const urls = {
            current: write(`${name}-current.html`, pair.zu ? zuPageHtml(current) : current),
            baseline: write(`${name}-0.13.0.html`, pair.zu ? zuPageHtml(baseline) : baseline),
        };
        const result = await cursorPair(browser, size, pair.label, pair.conditions, urls);
        console.log(`${example.id} ${pair.label}: 全体の倍率と倍率 1 の止まっている間 2 x ${Math.ceil(size.width / 10) * Math.ceil(size.height / 10)} 点、押している間 ${result.presses} 点、違う点 ${result.different}`);
        problems.push(...result.problems);
        different += result.different;
        presses += result.presses;
    }
    if (different !== allowed) problems.push(`違い: 期待 ${allowed} 点、実際 ${different} 点 (押した点 ${presses})`);
    return problems;
}

type Places = Array<[number, { x: number; y: number; width: number; height: number }]>;

// その頁の、ノードの場所
async function placesOn(browser: Browser, size: Size, url: string): Promise<Places> {
    const { page } = await openPage(browser, url, size);
    const places = await page.evaluate((): Places => [...(window as any).markdagStandalone.view.targets]);
    await page.context().close();
    return places;
}

// 頁の中で、ノードを places の場所に置き直す
function putAt(places: Places): void {
    const rects = new Map(places);
    (window as any).markdagStandalone.view.setOptions({
        animate: false,
        layoutOverride: (graph: any) => ({
            rects: new Map(graph.nodes.map(({ id }: any) => [id, rects.get(id)])),
            edges: graph.edges.map((edge: any) => ({ edge, source: [0, 0], target: [0, 0], isLayoutLink: graph.layoutParent.get(edge.target) === edge.source })),
        }),
    });
}

// 1 つの組の比べ (tools/cursor.ts の runCursorCheck と同じ): 倍率ごとに、止まっている間の全部の点と、今のビルドの頁で探した種類ごとの点を押している間の全部の点
async function cursorPair(
    browser: Browser,
    size: Size,
    title: string,
    conditions: 'sceneConditions' | 'framesConditions',
    urls: { current: string; baseline: string },
): Promise<{ problems: string[]; different: number; presses: number }> {
    const problems: string[] = [];
    // tools/cursor.ts の既定: 10px 刻み、押してから集めるまで 800ms、表示位置を置いてから 10 コマ待つ
    const step = 10;
    const holdMs = 800;
    const settleFrames = 10;
    const pages = [
        { label: `${title} 今のビルド`, url: urls.current },
        { label: `${title} 0.13.0`, url: urls.baseline },
    ];
    const current = urls.current;
    // 1 回ごとに新しい頁で開く (前の点のマウスの位置と押した結果を持ち越さない)
    const scanOn = async (url: string, label: string, transform: Transform, press: { x: number; y: number } | null): Promise<CursorScan> => {
        const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.deviceScaleFactor });
        try {
            const page = await context.newPage();
            const errors: string[] = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.goto(url);
            await page.waitForFunction(() => Boolean((window as any).markdagStandalone?.view), null, { timeout: WAIT });
            if (url === current) await page.evaluate(putAt, places);
            await page.evaluate((t) => (window as any).markdagStandalone.view.setTransform(t), transform);
            await frames(page, settleFrames);
            let scan: CursorScan;
            if (press) {
                await page.mouse.move(press.x, press.y);
                await page.mouse.down();
                try {
                    await sleep(holdMs);
                    scan = await page.evaluate(scanInPage, { step, at: press });
                } finally {
                    await page.mouse.up();
                }
            } else {
                scan = await page.evaluate(scanInPage, { step, at: null });
            }
            problems.push(...pageErrors(label, errors));
            return scan;
        } finally {
            await context.close();
        }
    };
    // ノードの間隔は 0.13.0 と違うので、今のビルドの頁では、ノードを 0.13.0 の頁と同じ場所に置いて比べる
    const places = await placesOn(browser, size, urls.baseline);
    let different = 0;
    let presses = 0;
    for (const [scaleName, scene] of [
        ['全体の倍率', 'static-fit'],
        ['倍率 1', 'static-1'],
    ] as const) {
        const scale = `${title} ${scaleName}`;
        const transform = sceneTransform(conditions, scene);
        const [restA, restB] = [await scanOn(pages[0]!.url, pages[0]!.label, transform, null), await scanOn(pages[1]!.url, pages[1]!.label, transform, null)];
        const rest = compareScans(restA, restB);
        different += rest.different;
        if (rest.different > 0) problems.push(`${scale} 止まっている間: ${rest.points} 点のうち違う点 ${rest.different}: ${rest.examples.join('; ')}`);

        const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.deviceScaleFactor });
        let targets: Target[];
        try {
            const page = await context.newPage();
            await page.goto(current);
            await page.waitForFunction(() => Boolean((window as any).markdagStandalone?.view), null, { timeout: WAIT });
            await page.evaluate(putAt, places);
            await page.evaluate((t) => (window as any).markdagStandalone.view.setTransform(t), transform);
            await frames(page, settleFrames);
            targets = await page.evaluate(targetsInPage, 20);
        } finally {
            await context.close();
        }
        for (const target of targets) {
            if (!target.found) continue;
            presses += 1;
            const point = { x: target.x, y: target.y };
            const [a, b] = [await scanOn(pages[0]!.url, pages[0]!.label, transform, point), await scanOn(pages[1]!.url, pages[1]!.label, transform, point)];
            // 線を押す点は、0.13.0 の頁では線の上にないことがある。そのときは、今のビルドの頁で線に当たって pointer になることだけを見る
            const isLineOnlyNow = target.kind === 'edge' && a.at !== null && b.at !== null && isOnLine(a.at.path) && !isOnLine(b.at.path);
            const c = isLineOnlyNow ? { points: 0, different: 0, examples: [] } : compareScans(a, b);
            const label = `${scale} 押している間 ${target.kind} (${point.x}, ${point.y})`;
            const isSameHit = a.at !== null && b.at !== null && withoutNewLayers(a.at.path) === withoutNewLayers(b.at.path) && a.at.cursor === b.at.cursor;
            const sameAt = target.kind === 'edge' ? a.at !== null && isOnLine(a.at.path) && a.at.cursor === 'pointer' : isSameHit;
            different += c.different + (sameAt ? 0 : 1);
            if (c.different > 0) problems.push(`${label}: ${c.points} 点のうち違う点 ${c.different}: ${c.examples.join('; ')}`);
            if (!sameAt) problems.push(`${label}: 押した点の要素とカーソルが違う: 今 ${JSON.stringify(a.at)}、0.13.0 ${JSON.stringify(b.at)}`);
            // 押している間の状態を比べたことになっているか (tools/cursor.ts の合格の条件の残り)
            if (!a.at?.active || !b.at?.active) problems.push(`${label}: 押した点が :active でない (今 ${a.at?.active}、0.13.0 ${b.at?.active})`);
            if (target.kind !== 'legend' && (!a.viewportActive || !b.viewportActive)) problems.push(`${label}: ビューポートが :active でない (今 ${a.viewportActive}、0.13.0 ${b.viewportActive})`);
            if (target.kind === 'blank' && (a.at?.cursor !== 'grabbing' || b.at?.cursor !== 'grabbing')) problems.push(`${label}: 何もない所を押している間のカーソルが grabbing でない (今 ${a.at?.cursor}、0.13.0 ${b.at?.cursor})`);
        }
    }
    return { problems, different, presses };
}

// ---- sweep: states.md の状態 x 出来事 (tools/examples-behavior.ts の putState と sendEvent と同じ) ----
// LoD は、出来事を送る直前と直後に頁の中で同じタスクのうちに読む (道具は出来事の 2 コマ後に読んだが、大きな文書の 2 コマは込んだ環境で
// LoD の待ち (200ms) を超えることがあり、出来事のあとの LoD ではなく待ちが切れたあとを読んでしまうため)

// 状態に置き、置き終えた時刻とそのときの LoD を返す
async function putState(page: Page, state: string, start: Transform): Promise<{ lod: boolean; at: number }> {
    return page.evaluate(
        async ([s, fold, from]) => {
            const ex = (window as any).__ex;
            const v = ex.v;
            v.setTransform(from);
            await new Promise((r) => requestAnimationFrame(r));
            if (s === 'S2') ex.press();
            if (s === 'S3' || s === 'S4') {
                ex.press();
                for (let i = 0; i < 3; i += 1) ex.move(10 * (i + 1), 5 * (i + 1));
            }
            if (s === 'S4') ex.release();
            if (s === 'S5') for (let i = 0; i < 3; i += 1) ex.wheel(-8);
            if (s === 'S6') for (let i = 0; i < 3; i += 1) ex.wheel(-2, true);
            if (s === 'S7') {
                v.setOptions({ animate: true });
                v.setFolded([fold]);
            }
            if (s === 'S8') (document.querySelector('.mdag-note-mark') as HTMLElement | null)?.click();
            if (s === 'L2') v.zoomBy(0.95, { x: 800, y: 448 });
            if (s === 'L3') {
                v.setTransform({ x: 20, y: 195, k: 0.3 });
                v.zoomBy(1.01, { x: 800, y: 448 });
                v.zoomBy(1.1, { x: 800, y: 448 });
            }
            return { lod: ex.lod() as boolean, at: performance.now() };
        },
        [state, FOLD_NODE, start] as const,
    );
}

interface Sent {
    lodBefore: boolean;
    lodAfter: boolean;
    startAt: number;
    endAt: number;
}

// 出来事を 1 つ送り、送る直前と直後の LoD と時刻を返す。E10 (ページの領域の変化) は頁の外から送るので、直前と直後を別に読む
async function sendEvent(page: Page, event: string, resizeTo: { width: number; height: number }): Promise<Sent> {
    if (event === 'E10') {
        const start = await page.evaluate(() => ({ lod: (window as any).__ex.lod() as boolean, at: performance.now() }));
        await page.setViewportSize(resizeTo);
        const end = await page.evaluate(() => ({ lod: (window as any).__ex.lod() as boolean, at: performance.now() }));
        return { lodBefore: start.lod, lodAfter: end.lod, startAt: start.at, endAt: end.at };
    }
    return page.evaluate(
        async ([e, fold]) => {
            const ex = (window as any).__ex;
            const v = ex.v;
            const viewport = document.querySelector('.mdag-viewport') as HTMLElement;
            const lodBefore = ex.lod() as boolean;
            const startAt = performance.now();
            if (e === 'E1') ex.press();
            if (e === 'E2') ex.move(20, 10);
            if (e === 'E3') ex.release();
            if (e === 'E4') ex.wheel(-8);
            if (e === 'E5') ex.wheel(-2, true);
            if (e === 'E6') {
                viewport.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 800, clientY: 448 }));
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
            if (e === 'E7') {
                const box = document.querySelector('.mdag-node[data-has-details] .mdag-box, .mdag-box') as HTMLElement | null;
                box?.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }));
            }
            if (e === 'E8') (document.querySelector('.mdag-note-mark') as HTMLElement | null)?.click();
            if (e === 'E9') {
                const d = v.getDocument();
                v.setDocument(d.parsed, d.model, false);
            }
            if (e === 'E11') v.setOptions({ theme: 'dark' });
            if (e === 'E12') v.setTransform({ x: 20, y: 540, k: 0.15 });
            if (e === 'E13') {
                v.setOptions({ animate: true });
                v.setFolded([...v.getFolded(), fold + 1]);
            }
            if (e === 'E14') await new Promise((r) => setTimeout(r, 400));
            return { lodBefore, lodAfter: ex.lod() as boolean, startAt, endAt: performance.now() };
        },
        [event, FOLD_NODE] as const,
    );
}

interface CellRead {
    sent: Sent;
    after: ViewState;
    later: ViewState;
    errors: string[];
    // 状態の LoD が、出来事を送る前に変わらなかったか (置いてから送るまでに LoD の待ちが切れていないか)
    held: boolean;
    attempts: number;
    gapMs: number;
}

// 状態に置き直す回数の上限。置いてから出来事を送るまでに状態の LoD の待ちが切れた回は、その状態で出来事を送れていないので置き直す
const PUT_ATTEMPTS = 3;

// マスごとに頁を読み直し、状態に置いてから出来事を 1 つ送り、あと (2 コマ後) と 250ms 後を読む
async function readCell(opened: Opened, url: string, size: Size, state: string, event: string, resizeTo: { width: number; height: number }, start: Transform): Promise<CellRead> {
    const { page, errors } = opened;
    for (let attempt = 1; ; attempt += 1) {
        await page.setViewportSize({ width: size.width, height: size.height });
        await load(page, url);
        await page.evaluate(installHelpers);
        errors.length = 0;
        const put = await putState(page, state, start);
        const sent = await sendEvent(page, event, resizeTo);
        await frames(page, 2);
        const after = await readState(page);
        await sleep(250);
        const later = await readState(page);
        const held = put.lod === sent.lodBefore;
        if (held || attempt >= PUT_ATTEMPTS) return { sent, after, later, errors: [...errors], held, attempts: attempt, gapMs: Math.round(sent.startAt - put.at) };
    }
}

const SWEEP_EXPECT_KEYS = ['transformSameAs0130', 'foldedSameAs0130', 'popoverSameAs0130', 'outerOnGrid', 'sumMatchesFround', 'errors'];

// LoD の待ち (最後のズームの操作から文字に戻すまで) と、その前後で認める 1 コマの幅 (lod-settle の 183〜217ms と同じ)
const LOD_WAIT_MS = 200;
const LOD_WAIT_FRAME_MS = 17;

// 承認した記録の「出来事の直後の LoD」を、この回の時刻で読み替える。E10 (ページの領域の変化) は頁の外から送るので、込んだ環境では
// 出来事だけで LoD の待ちを超えることがある。状態に置いてから出来事の終わりまでが待ちを 1 コマ超えたら、直後は待ちが切れたあとなので
// LoD なしを期待にする。待ちの前後 1 コマの間は、記録どおりと LoD なしのどちらも認める。ほかの出来事は頁の中で同じタスクのうちに送るので読み替えない
function expectedLodOf(event: string, recorded: unknown, actual: { before: boolean; after: boolean; later250: boolean }, placedToEndMs: number): { expected: unknown; note: string } {
    const lod = recorded as { before?: unknown; after?: unknown; later250?: unknown };
    if (event !== 'E10' || lod.after !== true || placedToEndMs < LOD_WAIT_MS - LOD_WAIT_FRAME_MS) return { expected: recorded, note: '' };
    const timedOut = { ...lod, after: false };
    if (placedToEndMs > LOD_WAIT_MS + LOD_WAIT_FRAME_MS || actual.after === false) {
        return { expected: timedOut, note: `置いてから出来事の終わりまで ${placedToEndMs}ms で LoD の待ち (${LOD_WAIT_MS}ms) を超えたので、直後は LoD なしを期待にした` };
    }
    return { expected: recorded, note: '' };
}

// 0.13.0 の頁を join の行を外した写しで作って比べる sweep (layout-direction の deviations.md F11-29〜38)。
// 書かない図でも join に集約点が入るようになり、元の計画書では 0.13.0 と配置が違うため。ほかの sweep は元の計画書と measure.html のまま
const SWEEP_WITHOUT_JOIN = new Set(['sweep-L1', 'sweep-L2', 'sweep-S1', 'sweep-S2', 'sweep-S3', 'sweep-S4', 'sweep-S5', 'sweep-S6', 'sweep-S7', 'sweep-S8']);

// sweep で比べる 2 つの頁の URL。SWEEP_WITHOUT_JOIN の例は、写しを今のビルドで単体の HTML にした頁と、measure.html の素材だけを写しの素材に替えた頁
async function sweepPages(example: BehaviorExample, current: string): Promise<{ current: string; baseline: string; problems: string[] }> {
    if (!SWEEP_WITHOUT_JOIN.has(example.name)) return { current, baseline: baselinePageUrl(), problems: [] };
    requireInputs('documentNoJoin');
    const problems: string[] = [];
    // 素材の形が 0.13.0 と同じこと (素材を替えて 0.13.0 の頁を作れること) を、元の計画書の素材で確かめる (cursor-hit と同じ)
    if (dataBlockOf(await currentPageHtml('document', true)) !== dataBlockOf(baselineHtml())) problems.push('今のビルドで作った計画書の素材が 0.13.0 の頁の素材と違う (素材を替えて 0.13.0 の頁を作れない)');
    const html = await currentPageHtml('documentNoJoin');
    const write = (name: string, content: string): string => {
        const file = test.info().outputPath(name);
        writeFileSync(file, content);
        return pathToFileURL(file).href;
    };
    return { current: write('nojoin-current.html', html), baseline: write('nojoin-0.13.0.html', baselineHtmlWithData(html)), problems };
}

async function sweep({ browser, example, spec, current: currentPage, size }: RunContext): Promise<string[]> {
    requireInputs('baselinePage');
    const expected = spec.expect ?? {};
    const pagesOf = await sweepPages(example, currentPage);
    const current = pagesOf.current;
    const baselineUrl = pagesOf.baseline;
    const problems = [...pagesOf.problems, ...unknownKeys(expected, SWEEP_EXPECT_KEYS, 'expect')];
    const { state, cells } = sweepCells(example);
    const resized = readText('conditions.出来事', spec.conditions?.出来事, /E10 はページの領域を (\d+) x (\d+) に/);
    const resizeTo = { width: Number(resized[1]), height: Number(resized[2]) };
    // LoD の付け外し (states.md の L 表) は expect の欄にないので、承認した記録 (measured.rows の lod) と比べる
    const rows = new Map<string, { lod?: unknown }>(((spec.measured?.rows ?? []) as Array<{ cell: string; lod?: unknown }>).map((row) => [row.cell, row]));
    const opened = { current: await openPage(browser, current, size), baseline: await openPage(browser, baselineUrl, size) };
    try {
        // ノードの間隔は 0.13.0 と違うので、全体を入れた表示位置も違う。0.13.0 の頁で入れた表示位置に、両方の頁を置いて始める
        const start = await opened.baseline.page.evaluate((): Transform => {
            const { v } = (window as any).__ex;
            v.fit();
            const { x, y, k } = v.getTransform();
            return { x, y, k };
        });
        for (const cell of cells) {
            const imp = await readCell(opened.current, current, size, state, cell.event, resizeTo, start);
            const base = await readCell(opened.baseline, baselineUrl, size, state, cell.event, resizeTo, start);
            const check = layerCheck(imp.after);
            const row: Record<string, unknown> = {
                transformSameAs0130: JSON.stringify(imp.after.transform) === JSON.stringify(base.after.transform),
                foldedSameAs0130: imp.after.folded === base.after.folded,
                popoverSameAs0130: imp.after.popover === base.after.popover,
                outerOnGrid: check?.outerOnGrid ?? null,
                sumMatchesFround: check?.sumMatchesFround ?? null,
                errors: [...imp.errors, ...base.errors],
            };
            const detail = `今 ${JSON.stringify({ transform: imp.after.transform, pan: imp.after.pan, canvas: imp.after.canvas, folded: imp.after.folded, popover: imp.after.popover })}、0.13.0 ${JSON.stringify({ transform: base.after.transform, folded: base.after.folded, popover: base.after.popover })}`;
            for (const key of SWEEP_EXPECT_KEYS) {
                if (key in expected) problems.push(...compareValue(`${cell.id} ${key}`, expected[key], row[key]).map((line) => `${line} (${detail})`));
            }
            if (!imp.held) problems.push(`${cell.id}: 状態 ${state} に置いてから出来事を送るまでに LoD が外れた (${imp.attempts} 回とも。最後の回は置いてから ${imp.gapMs}ms)`);
            const recorded = rows.get(cell.id);
            if (!recorded || recorded.lod === undefined) problems.push(`${cell.id}: measured.rows に LoD の記録がない`);
            else {
                const lod = { before: imp.sent.lodBefore, after: imp.sent.lodAfter, later250: imp.later.lod };
                const placedToEndMs = Math.round(imp.gapMs + imp.sent.endAt - imp.sent.startAt);
                const { expected: expectedLod, note } = expectedLodOf(cell.event, recorded.lod, lod, placedToEndMs);
                if (note) console.log(`${example.id} ${cell.id}: ${note}`);
                problems.push(...compareValue(`${cell.id} LoD (出来事の直前、直後、250ms 後)`, expectedLod, lod).map((line) => `${line} (出来事は置いてから ${imp.gapMs}ms、出来事の長さ ${Math.round(imp.sent.endAt - imp.sent.startAt)}ms${note ? `。${note}` : ''})`));
            }
            if (imp.attempts > 1) console.log(`${example.id} ${cell.id}: 置いてから出来事を送るまでに LoD の待ちが切れたので置き直した (${imp.attempts} 回目で${imp.held ? '送れた' : 'も送れず'})`);
        }
    } finally {
        await opened.current.page.context().close();
        await opened.baseline.page.context().close();
    }
    return problems;
}

const RUNNERS: Record<string, (context: RunContext) => Promise<string[]>> = {
    'dom-shape': domShape,
    'layer-split-dpr1': layerSplit,
    'layer-split-dpr2': layerSplit,
    'api-limits': apiLimits,
    'api-sequence': apiSequence,
    'lod-settle-view': lodSettle,
    'lod-settle-edit': lodSettle,
    'lod-calls': lodCalls,
    'lod-hysteresis': lodHysteresis,
    'lod-hides': lodHides,
    'async-drag-during-fold': asyncDragDuringFold,
    'async-replace-during-lod': asyncReplaceDuringLod,
    'dpr-change': dprChange,
    resize,
    'press-on-box': pressOnBox,
    'cursor-hit': cursorHit,
};

const runnerOf = (name: string): ((context: RunContext) => Promise<string[]>) | undefined => (name.startsWith('sweep-') ? sweep : RUNNERS[name]);

const timeoutOf = (name: string): number => (name === 'cursor-hit' ? 600_000 : name.startsWith('sweep-') ? 300_000 : 120_000);

test.describe('受け入れの例 pan-zoom-perf: 挙動', () => {
    // 挙動の例は chromium (playwright、headless) で書き起こした (conditions.browser)。dpr-change は chromium の CDP で画面の倍率を変える。
    // Safari の速さと見た目の例は別の受け入れの道具が回す
    test.skip(({ browserName }) => browserName !== 'chromium', '挙動の例は chromium で書き起こした (conditions.browser)');

    test('例の数: 承認した数と、ディレクトリにある例の数と、回す手順のある例が同じ', () => {
        expect(behaviorNames().length).toBe(APPROVED_BEHAVIOR_COUNT);
        expect(behaviorNames().filter((name) => !runnerOf(name))).toEqual([]);
        expect(Object.keys(RUNNERS).filter((name) => !behaviorNames().includes(name))).toEqual([]);
    });

    // ディレクトリにある例を 1 件残らず試験にする (欠けたファイルや読めない期待は、その例の試験が落とす)
    for (const example of EXAMPLES) {
        test(`${example.id} (${example.spec?.kind ?? '?'})`, async ({ browser }) => {
            test.setTimeout(timeoutOf(example.name));
            const spec = specOf(example);
            const run = runnerOf(example.name);
            if (!run) throw new Error(`${example.id}: この例を回す手順がない`);
            requireInputs('document');
            const file = test.info().outputPath('current.html');
            writeFileSync(file, await currentPageHtml());
            const problems = await run({ browser, example, spec, current: pathToFileURL(file).href, size: windowOf(spec) });
            expect(problems).toEqual([]);
        });
    }
});
