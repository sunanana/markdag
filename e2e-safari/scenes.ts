// 見た目の場面 (組) を、決まった表示の位置と操作の手順で描いて撮る部品。
// 組ごと、描き方 (改善した描き方、合成の層を切った描き方、0.13.0 の基準) ごとに頁を読み直し、読み込みのあと 10 フレーム待ち、
// 前に出して何もしていないときの rAF が 60fps であることを確かめてから手順を始める。手順のあと 5 フレームと 1.5 秒で 1 枚目 (t0、止めた直後)、
// そのまま 5 秒と 2 フレームで 2 枚目 (t5) を撮る (承認した絵を撮った records/visual-2/conditions.json の sceneRules と同じ待ち)。
// 手順: setTransform (公開の view.setTransform)、pan と zoom (頁の中の合成のイベント)、fold (view.setFolded)、popover (詳細の印の click())、wait、
// hover (cliclick でマウスをノードの箱へ動かす)、replaceDocument (view.getDocument / setDocument)、focusNode (view.focusNode)、panBy (view.panBy)。
// 同じ組と描き方は 1 回の実行の中で撮り直さず、撮った結果を使い回す (代表の場面と全部の場面の組で同じ手順の組がある)。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capturePage } from './capture';
import { fileSha256, pixelHash } from './compare';
import { screenMapOf, toScreen, type ScreenMap } from './drag';
import { ensureFrontAt60, gpuUtilization, guarded, mousePosition, moveMouse, uptimeText, type Attempt, type SegmentCheck } from './env';
import { readPng } from './png';
import type { AppName } from './page';
import { callProbe, evalJson, navigate, runJs, sleep, waitFor, waitForProbe, windowBounds } from './safari';

export interface Transform {
    x: number;
    y: number;
    k: number;
}

export type Step =
    | ({ op: 'setTransform' } & Transform)
    | { op: 'pan'; x: number; y: number; stepX: number; stepY: number; frames: number; turnEvery?: number }
    | { op: 'zoom'; x: number; y: number; deltaY: number; frames: number; turnEvery?: number }
    | { op: 'fold'; ids: number[]; settleMs: number }
    | { op: 'popover'; node: number }
    | { op: 'wait'; ms: number }
    | { op: 'hover'; node: number; waitMs: number }
    | { op: 'replaceDocument'; settleMs: number }
    | { op: 'focusNode'; node: number; k: number; settleMs: number }
    | { op: 'panBy'; x: number; y: number };

export interface Combo {
    id: string;
    app: AppName | null;
    theme: 'light' | 'dark';
    interaction: 'view' | 'edit';
    scale: string;
    steps: Step[];
    // 使う側のアプリの CSS の動き (document.getAnimations()) が終わるまで待ってから撮る
    waitAnimations: boolean;
    expected?: Transform;
    expectedFolded?: number[];
    expectedPopover?: number | null;
}

export type Renderer = 'improved' | 'noComposite' | 'baseline';
export const RENDERERS: Renderer[] = ['improved', 'noComposite', 'baseline'];
export const RENDERER_LABEL: Record<Renderer, string> = { improved: '改善した描き方', noComposite: '合成の層を切った描き方', baseline: '0.13.0 の基準' };

// 承認した絵を撮ったときの待ち (records/visual-2/conditions.json の sceneSettings)
export const SETTINGS = {
    afterLoadFrames: 10,
    beforeCaptureFrames: 5,
    beforeCaptureMs: 1500,
    laterCaptureMs: 5000,
    laterCaptureFrames: 2,
    // 1 フレームが重い頁 (0.13.0 の引いた倍率) で、計測の関数の結果を取りに行くまで待つ見込み (ms)
    frameEstimateMs: { fit: 300, '0.15': 150, '0.3': 40, '0.87': 17, '1': 17, '1.5': 17 } as Record<string, number>,
};

// 表示位置 (x、y、k) を同じとみなす差の上限。同じ手順でも、ホイールの区切りの取り直しで描き方の間や回の間に 1e-13 ほど違うことがある
// (records/visual-2 の zoom-pan-1-light。描く位置は Math.fround で同じになり、絵は変わらない)
export const TRANSFORM_TOLERANCE = 1e-9;

export interface PageRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface ShotState {
    transform: Transform | null;
    folded: number[];
    popover: number | null;
    dark: boolean;
    layout: { viewport: PageRect | null; legend: PageRect | null; popover: PageRect | null };
    willChange: string | null;
    marks: { dvMarkdag: number; dvChanged: number };
}

export interface Shot {
    image: string;
    rawImage: string;
    sha256: string;
    pixelHash: string;
    state: ShotState;
    page: PageRect;
    afterStepsMs: number;
}

export interface ComboRun {
    comboId: string;
    renderer: Renderer;
    page: string;
    shots: { t0: Shot; t5: Shot };
    matched: { transform: boolean | null; folded: boolean | null; popover: boolean | null };
    hover: { page: { x: number; y: number }; screen: { x: number; y: number }; hovered: boolean } | null;
    animations: { before: number; waitedMs: number } | null;
    startedAt: string;
    durationMs: number;
    host: { uptime: string; gpu: number | null };
    attempts: Attempt[];
}

const STATE_JS = `(function () {
    const view = window.markdagStandalone && window.markdagStandalone.view;
    const popover = document.querySelector('.mdag-popover:not([hidden])');
    const rect = function (selector) {
        const element = document.querySelector(selector);
        if (!element || element.hidden || element.getClientRects().length === 0) return null;
        const r = element.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    const pan = document.querySelector('.mdag-pan');
    return {
        transform: view ? view.getTransform() : null,
        folded: view ? view.getFolded() : [],
        popover: popover && popover.dataset.id ? Number(popover.dataset.id) : null,
        dark: document.querySelector('.markdag-dark') !== null,
        layout: { viewport: rect('.mdag-viewport'), legend: rect('.mdag-legend'), popover: rect('.mdag-popover') },
        willChange: pan ? getComputedStyle(pan).willChange : null,
        marks: { dvMarkdag: document.querySelectorAll('.markdag.dv-markdag').length, dvChanged: document.querySelectorAll('.mdag-node.dv-changed').length },
    };
})()`;

export const shotState = (windowId: number): ShotState => evalJson<ShotState>(windowId, STATE_JS);

export function takeShot(windowId: number, image: string, rawImage: string, afterStepsMs: number): Shot {
    const state = shotState(windowId);
    const capture = capturePage(windowId, { file: image, rawFile: rawImage });
    return { image, rawImage, sha256: fileSha256(readFileSync(image)), pixelHash: pixelHash(readPng(image)), state, page: capture.page, afterStepsMs };
}

const transformOf = (windowId: number): Transform | null => evalJson<Transform | null>(windowId, 'window.markdagStandalone.view.getTransform()');

export const sameTransform = (a: Transform | null, b: Transform | undefined): boolean | null =>
    b === undefined ? null : a !== null && Math.abs(a.x - b.x) <= TRANSFORM_TOLERANCE && Math.abs(a.y - b.y) <= TRANSFORM_TOLERANCE && Math.abs(a.k - b.k) <= TRANSFORM_TOLERANCE;

export interface SceneContext {
    // 撮るブラウザの名前 (撮った結果を使い回す鍵に入れる)
    browser: string;
    windowId: number;
    map: ScreenMap;
    // マウスの置き場所 (計測用のウィンドウの外)
    parking: { x: number; y: number };
    shotDir: string;
    pageFor: (app: AppName | null, renderer: Renderer) => string;
    cache: Map<string, ComboRun>;
    log: (line: string) => void;
}

interface StepState {
    hover: ComboRun['hover'];
}

async function runStep(ctx: SceneContext, state: StepState, step: Step, frameMs: number): Promise<void> {
    const { windowId } = ctx;
    switch (step.op) {
        case 'setTransform':
            runJs(windowId, `window.markdagStandalone.view.setTransform(${JSON.stringify({ x: step.x, y: step.y, k: step.k })}); "ok"`);
            await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
            return;
        case 'pan':
            await callProbe(windowId, 'pan', [{ x: step.x, y: step.y, stepX: step.stepX, stepY: step.stepY, frames: step.frames, turnEvery: step.turnEvery }], {
                expectedMs: step.frames * frameMs,
                pollMs: 1000,
            });
            return;
        case 'zoom':
            await callProbe(windowId, 'zoom', [{ x: step.x, y: step.y, deltaY: step.deltaY, frames: step.frames, turnEvery: step.turnEvery }], {
                expectedMs: step.frames * frameMs,
                pollMs: 1000,
            });
            return;
        case 'fold':
            runJs(windowId, `window.markdagStandalone.view.setFolded(${JSON.stringify(step.ids)}); "ok"`);
            await sleep(step.settleMs);
            await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
            return;
        case 'popover': {
            const clicked = evalJson<boolean>(
                windowId,
                `(function () { const mark = document.querySelector('.mdag-node[data-id="${step.node}"] .mdag-note-mark'); if (!mark) return false; mark.click(); return true; })()`,
            );
            if (!clicked) throw new Error(`ノード ${step.node} に詳細の印 (.mdag-note-mark) がありません`);
            await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
            return;
        }
        case 'wait':
            await sleep(step.ms);
            return;
        case 'hover': {
            // ノードの箱の中で、画面の整数の点に乗り、elementFromPoint が箱を返す点を、箱の中心から近い順に試す
            // (全体の倍率では箱の高さが数 CSS px で、中心を画面の点に丸めると箱から外れることがある)
            const map = ctx.map;
            const rect = evalJson<{ left: number; top: number; right: number; bottom: number } | null>(
                windowId,
                `(function () { const box = document.querySelector('.mdag-node[data-id="${step.node}"] .mdag-box'); if (!box) return null; const r = box.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`,
            );
            if (!rect) throw new Error(`ノード ${step.node} の箱がありません`);
            const center = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
            const toPage = (s: { x: number; y: number }) => ({ x: s.x - map.windowLeft - map.pageOffsetX, y: s.y - map.windowTop - map.pageOffsetY });
            const centerScreen = toScreen(map, center);
            const candidates: Array<{ x: number; y: number }> = [];
            for (let dy = -40; dy <= 40; dy += 1) {
                for (let dx = -40; dx <= 40; dx += 1) {
                    const p = toPage({ x: centerScreen.x + dx, y: centerScreen.y + dy });
                    if (p.x > rect.left && p.x < rect.right && p.y > rect.top && p.y < rect.bottom) candidates.push(p);
                }
            }
            candidates.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y));
            const index = evalJson<number>(
                windowId,
                `(function () { const box = document.querySelector('.mdag-node[data-id="${step.node}"] .mdag-box'); const points = ${JSON.stringify(candidates.slice(0, 200))}; return points.findIndex((p) => { const hit = document.elementFromPoint(p.x, p.y); return !!hit && box.contains(hit); }); })()`,
            );
            if (index < 0) throw new Error(`ノード ${step.node} の箱の中に、画面の整数の点で箱に当たる点がありません`);
            const page = candidates[index]!;
            const screen = toScreen(map, page);
            moveMouse(screen);
            await sleep(step.waitMs);
            await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
            const hovered = evalJson<boolean>(windowId, `document.querySelector('.mdag-node[data-id="${step.node}"]:hover') !== null`);
            state.hover = { page, screen, hovered };
            return;
        }
        case 'replaceDocument':
            runJs(windowId, '(function () { const view = window.markdagStandalone.view; const d = view.getDocument(); view.setDocument(d.parsed, d.model, false); return "ok"; })()');
            await sleep(step.settleMs);
            await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
            return;
        case 'panBy':
            runJs(windowId, `window.markdagStandalone.view.panBy(${step.x}, ${step.y}); "ok"`);
            await callProbe(windowId, 'settle', [3], { expectedMs: 3 * frameMs });
            return;
        case 'focusNode': {
            runJs(windowId, `window.markdagStandalone.view.focusNode(${step.node}, ${step.k}); "ok"`);
            await sleep(step.settleMs);
            let current = transformOf(windowId);
            for (let i = 0; i < 10; i += 1) {
                await callProbe(windowId, 'settle', [2], { expectedMs: 2 * frameMs });
                const next = transformOf(windowId);
                if (JSON.stringify(next) === JSON.stringify(current)) break;
                current = next;
            }
            return;
        }
    }
}

async function waitAnimationsDone(windowId: number, timeoutMs = 20_000): Promise<{ before: number; waitedMs: number }> {
    const count = (): number => evalJson<number>(windowId, "document.getAnimations().filter((a) => a.playState !== 'finished').length");
    const before = count();
    const start = Date.now();
    while (count() > 0) {
        if (Date.now() - start > timeoutMs) throw new Error(`CSS の動きが ${timeoutMs}ms で終わりませんでした`);
        await sleep(250);
    }
    return { before, waitedMs: Date.now() - start };
}

export const insideWindow = (windowId: number, point: { x: number; y: number }): boolean => {
    const b = windowBounds(windowId);
    return point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom;
};

// 頁を開き直して手順の前の状態にする (テーマ、GUI 編集のモードは手順の前に置く)
export async function loadPage(ctx: SceneContext, page: string, frameMs: number): Promise<void> {
    const { windowId } = ctx;
    if (insideWindow(windowId, mousePosition())) moveMouse(ctx.parking);
    navigate(windowId, page);
    await waitForProbe(windowId);
    if (readFileSync(page, 'utf8').includes('data-probe-js=')) await waitFor(windowId, 'document.documentElement.dataset.appReady === "1"', 30_000, '使う側のアプリの印');
    await callProbe(windowId, 'settle', [SETTINGS.afterLoadFrames], { expectedMs: SETTINGS.afterLoadFrames * frameMs });
    await ensureFrontAt60(windowId);
}

export const comboKey = (combo: Combo, renderer: Renderer, page: string, browser: string): string =>
    createHash('sha256')
        .update(JSON.stringify({ app: combo.app, theme: combo.theme, interaction: combo.interaction, steps: combo.steps, waitAnimations: combo.waitAnimations, renderer, page, browser }))
        .digest('hex')
        .slice(0, 10);

// 1 つの組を 1 つの描き方で撮る (撮った結果があれば使い回す)。人の入力が混じった回は無効として残し、もう 1 度だけやり直す
export async function captureCombo(ctx: SceneContext, combo: Combo, renderer: Renderer): Promise<ComboRun> {
    const page = ctx.pageFor(combo.app, renderer);
    const key = comboKey(combo, renderer, page, ctx.browser);
    const cached = ctx.cache.get(key);
    if (cached) return cached;
    const { windowId } = ctx;
    const frameMs = SETTINGS.frameEstimateMs[combo.scale] ?? 17;
    const hasHover = combo.steps.some((step) => step.op === 'hover');
    const name = `${combo.id}-${key}`;
    const files = (time: string): [string, string] => [join(ctx.shotDir, ctx.browser, renderer, `${name}-${time}.png`), join(ctx.shotDir, ctx.browser, 'raw', renderer, `${name}-${time}.window.png`)];
    const started = Date.now();
    let state: StepState = { hover: null };
    let animations: ComboRun['animations'] = null;
    try {
        const result = await guarded(
            `組 ${combo.id} (${RENDERER_LABEL[renderer]})`,
            windowId,
            (): SegmentCheck => (hasHover && state.hover ? { windowId, input: 'os', expectedMouse: state.hover.screen } : { windowId, input: 'none' }),
            async () => {
                if (combo.theme === 'dark') runJs(windowId, 'window.markdagStandalone.view.setOptions({ theme: "dark" }); "ok"');
                if (combo.interaction === 'edit') runJs(windowId, 'window.markdagStandalone.view.setOptions({ interaction: "edit" }); "ok"');
                for (const step of combo.steps) await runStep(ctx, state, step, frameMs);
                if (combo.waitAnimations) animations = await waitAnimationsDone(windowId);
                const stepsEnd = Date.now();
                await callProbe(windowId, 'settle', [SETTINGS.beforeCaptureFrames], { expectedMs: SETTINGS.beforeCaptureFrames * frameMs });
                await sleep(SETTINGS.beforeCaptureMs);
                const t0 = takeShot(windowId, ...files('t0'), Date.now() - stepsEnd);
                await sleep(SETTINGS.laterCaptureMs);
                await callProbe(windowId, 'settle', [SETTINGS.laterCaptureFrames], { expectedMs: SETTINGS.laterCaptureFrames * frameMs });
                const t5 = takeShot(windowId, ...files('t5'), Date.now() - stepsEnd);
                return { value: { t0, t5 } };
            },
            {
                invalidLog: join(ctx.shotDir, ctx.browser, 'invalid', `${name}-${renderer}.invalid.json`),
                prepare: async () => {
                    state = { hover: null };
                    await loadPage(ctx, page, frameMs);
                },
            },
        );
        const { t0 } = result.value;
        if (t0.state.dark !== (combo.theme === 'dark')) throw new Error(`${combo.id} のテーマが ${combo.theme} になっていません`);
        const run: ComboRun = {
            comboId: combo.id,
            renderer,
            page,
            shots: result.value,
            matched: {
                transform: sameTransform(t0.state.transform, combo.expected),
                folded: combo.expectedFolded === undefined ? null : JSON.stringify(t0.state.folded) === JSON.stringify(combo.expectedFolded),
                popover: combo.expectedPopover === undefined ? null : t0.state.popover === combo.expectedPopover,
            },
            hover: state.hover,
            animations,
            startedAt: new Date(started).toISOString(),
            durationMs: Date.now() - started,
            host: { uptime: uptimeText(), gpu: gpuUtilization() },
            attempts: result.attempts,
        };
        ctx.cache.set(key, run);
        ctx.log(`  ${combo.id} ${renderer}: t0 ${run.shots.t0.sha256.slice(0, 10)} t5 ${run.shots.t5.sha256.slice(0, 10)} 位置 ${JSON.stringify(t0.state.transform)} (${run.durationMs}ms、試み ${run.attempts.length})`);
        return run;
    } finally {
        if (hasHover && insideWindow(windowId, mousePosition())) moveMouse(ctx.parking);
    }
}

export async function makeScreenMap(windowId: number, file: string): Promise<ScreenMap> {
    await ensureFrontAt60(windowId);
    return screenMapOf(windowId, capturePage(windowId, { file }));
}
