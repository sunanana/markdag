// LoD (引いた倍率のズームの間だけ、ノードの箱の中身を代わりの絵にする) の速さと絵を測る部品。
// 頁を開いたあとに記録の部品 (KIT_JS) を入れ、図の root の data-lod の付け外しを MutationObserver で、ホイールのイベント (合成と本物) と rAF の時刻と一緒に記録する。
// speed: 頁の中の合成のホイールのズーム (1 フレームに 1 回) の fps と、ズームの間のホイールのうち LoD が付いていた回の数。
// osSpeed: 本物の OS のスクロール (os-wheel) のズームの fps (最初の本物のホイールのあとのフレームから、最後のホイールのあとの最初のフレームまで)。
// shot: ズームの操作を続ける小さなホイール (100ms ごとに寄せと引きの 1 組) を送りながら 2 秒後に撮り、止めて rAF を 1.5 秒記録し、
//       外れたあとに始まったフレームのいちばん長い間隔 (止まって文字に戻す 1 コマ) を出し、5 フレームと 1.5 秒待って止まったあとの絵を撮る。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capturePage } from './capture';
import { fileSha256, pixelHash } from './compare';
import { toScreen, type ScreenMap } from './drag';
import { ensureFrontAt60, gpuUtilization, guarded, mousePosition, moveMouse, recordEnvironment, topProcesses, type Attempt, type EnvironmentRecord } from './env';
import { readPng } from './png';
import { callProbe, evalJson, navigate, runJs, sleep, waitFor, waitForProbe } from './safari';
import { insideWindow, type Transform } from './scenes';

// ホイールのイベントからこの ms 以内の付け外しを、そのホイールによるものとみなす
const WHEEL_CAUSE_MS = 50;

const KIT_JS = String.raw`(function () {
    if (window.__lodKit) return 'exists';
    const root = document.querySelector('.markdag');
    const view = window.markdagStandalone && window.markdagStandalone.view;
    const vp = document.querySelector('.mdag-viewport');
    if (!root || !view || !vp) return 'missing';
    const t0 = performance.now();
    const now = () => Math.round((performance.now() - t0) * 100) / 100;
    const kit = { origin: performance.timeOrigin + t0, toggles: [], wheels: [], frames: null, tag: null, lastWheel: -1e9, lastKBefore: null, jiggle: 0 };
    window.addEventListener('wheel', (e) => {
        kit.lastWheel = now();
        kit.lastKBefore = view.getTransform().k;
        kit.wheels.push({ t: kit.lastWheel, dy: Math.round(e.deltaY * 1000) / 1000, trusted: e.isTrusted, k: kit.lastKBefore, tag: kit.tag });
    }, { capture: true, passive: true });
    new MutationObserver((records) => {
        for (const r of records) {
            const on = r.oldValue === null;
            const t = now();
            kit.toggles.push({ t, on, k: view.getTransform().k, sinceWheel: Math.round((t - kit.lastWheel) * 100) / 100, tag: kit.tag });
        }
    }).observe(root, { attributes: true, attributeFilter: ['data-lod'], attributeOldValue: true });
    const target = (x, y) => { const hit = document.elementFromPoint(x, y); return hit && vp.contains(hit) ? hit : vp; };
    const wheel = (x, y, dy) => target(x, y).dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, deltaY: dy, deltaMode: 0 }));
    kit.state = () => ({ lod: root.hasAttribute('data-lod'), transform: view.getTransform(), toggles: kit.toggles.length, wheels: kit.wheels.length, t: now() });
    kit.stopJiggle = () => { if (kit.jiggle) clearInterval(kit.jiggle); kit.jiggle = 0; };
    // 寄せと引きの 1 組を同じタスクの中で続けて送る (倍率は変わるたびに LoD の待ちを掛け直し、描くときには元の倍率に戻っている)
    kit.startJiggle = (x, y, dy, ms) => {
        kit.stopJiggle();
        kit.tag = 'jiggle';
        const pair = () => { wheel(x, y, -dy); wheel(x, y, dy); };
        pair();
        kit.jiggle = setInterval(pair, ms);
        return 'jiggling';
    };
    kit.startFrames = () => { kit.frames = []; const loop = (ts) => { if (!kit.frames) return; kit.frames.push(Math.round((ts - t0) * 100) / 100); requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 'recording'; };
    kit.stopFrames = () => { const f = kit.frames || []; kit.frames = null; return f; };
    kit.tagNow = (tag) => { kit.tag = tag; return now(); };
    window.__lodKit = kit;
    return 'installed';
})()`;

interface Toggle {
    t: number;
    on: boolean;
    k: number;
    sinceWheel: number;
    tag: string | null;
}

interface Wheel {
    t: number;
    dy: number;
    trusted: boolean;
    k: number;
    tag: string | null;
}

interface KitDump {
    toggles: Toggle[];
    wheels: Wheel[];
}

export interface LodPage {
    windowId: number;
    page: string;
    theme: 'light' | 'dark';
    interaction: 'view' | 'edit';
    start: Transform;
    // 1 フレームの見込み (計測の関数の結果を取りに行くまでの待ち)
    frameEstimateMs: number;
}

const SETTLE_FRAMES = 10;
export const JIGGLE = { x: 800, y: 448, dy: 0.05, ms: 100 };

async function preparePage(p: LodPage): Promise<void> {
    navigate(p.windowId, p.page);
    await waitForProbe(p.windowId);
    if (readFileSync(p.page, 'utf8').includes('data-probe-js=')) await waitFor(p.windowId, 'document.documentElement.dataset.appReady === "1"', 30_000, '使う側のアプリの印');
    await callProbe(p.windowId, 'settle', [SETTLE_FRAMES], { expectedMs: SETTLE_FRAMES * p.frameEstimateMs, pollMs: 500 });
    if (p.theme === 'dark') runJs(p.windowId, 'window.markdagStandalone.view.setOptions({ theme: "dark" }); "ok"');
    if (p.interaction === 'edit') runJs(p.windowId, 'window.markdagStandalone.view.setOptions({ interaction: "edit" }); "ok"');
    runJs(p.windowId, `window.markdagStandalone.view.setTransform(${JSON.stringify(p.start)}); "ok"`);
    await callProbe(p.windowId, 'settle', [SETTLE_FRAMES], { expectedMs: SETTLE_FRAMES * p.frameEstimateMs, pollMs: 500 });
    await ensureFrontAt60(p.windowId);
    const installed = runJs(p.windowId, KIT_JS);
    if (installed !== 'installed') throw new Error(`記録の部品を入れられませんでした (${installed})`);
}

const kitState = (windowId: number): { lod: boolean; transform: Transform; toggles: number; wheels: number; t: number } => evalJson(windowId, 'window.__lodKit.state()');
const kitDump = (windowId: number): KitDump => evalJson(windowId, '({ toggles: window.__lodKit.toggles, wheels: window.__lodKit.wheels })');

export interface Stats {
    frames: number;
    fps: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
    over33: number;
}

function frameStats(intervals: number[]): Stats {
    const sorted = [...intervals].sort((a, b) => a - b);
    const total = intervals.reduce((s, v) => s + v, 0);
    const mid = sorted.length >> 1;
    const median = sorted.length === 0 ? 0 : sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
    const r = (v: number): number => Math.round(v * 100) / 100;
    return { frames: intervals.length, fps: total > 0 ? r((intervals.length * 1000) / total) : 0, medianMs: r(median), p95Ms: r(p95), maxMs: r(sorted[sorted.length - 1] ?? 0), over33: intervals.filter((v) => v > 33.4).length };
}

// ズームの間のホイールのうち、そのホイールの処理のあとに LoD が付いていた回
function lodShare(wheels: Wheel[], toggles: Toggle[]): { wheels: number; withLod: number } {
    let withLod = 0;
    for (const w of wheels) {
        const last = toggles.filter((t) => t.t <= w.t + WHEEL_CAUSE_MS && t.t >= w.t - 1e-6).at(-1) ?? toggles.filter((t) => t.t < w.t).at(-1);
        if (last?.on) withLod += 1;
    }
    return { wheels: wheels.length, withLod };
}

// 止まって文字に戻したときの描き直し: 止まって外れた時刻 (ホイールから 50ms より離れた外し) のあとに始まったフレームのうち、いちばん長い間隔
function settleRedraw(frames: number[], toggles: Toggle[]): { detachAt: number | null; maxIntervalMs: number | null } {
    const detach = toggles.filter((t) => !t.on && !(t.sinceWheel >= 0 && t.sinceWheel < WHEEL_CAUSE_MS)).at(-1);
    if (!detach) return { detachAt: null, maxIntervalMs: null };
    let max = 0;
    for (let i = 1; i < frames.length; i += 1) {
        const start = frames[i - 1] ?? 0;
        if (start >= detach.t - 17 && start <= detach.t + 400) max = Math.max(max, (frames[i] ?? 0) - start);
    }
    return { detachAt: detach.t, maxIntervalMs: Math.round(max * 100) / 100 };
}

export interface ZoomSpec {
    x: number;
    y: number;
    deltaY: number;
    frames: number;
    turnEvery?: number;
}

export interface ZoomRun {
    run: number;
    stats: Stats & { intervals: number[] };
    transformBefore: Transform;
    transformAfter: Transform;
    ratio: number;
    lodDuringZoom: { wheels: number; withLod: number };
    toggles: number;
    envBefore: EnvironmentRecord;
    envAfter: EnvironmentRecord;
    psBefore: string;
    psAfter: string;
    gpu: number | null;
    attempts: Attempt[];
}

// 合成のホイールのズーム。minScaleRatio (寄せが多い) / maxScaleRatio (引きが多い) で、ズームが図に効いたかを確かめる
export async function measureZoom(p: LodPage, zoom: ZoomSpec, check: { minScaleRatio?: number; maxScaleRatio?: number }, run: number, invalidLog: string): Promise<ZoomRun> {
    const result = await guarded(
        `ズーム ${run} 回目`,
        p.windowId,
        () => ({ windowId: p.windowId, input: 'none' }),
        async () => {
            const psBefore = topProcesses();
            const envBefore = await recordEnvironment(p.windowId);
            const transformBefore = kitState(p.windowId).transform;
            const zoomed = await callProbe<{ stats: Stats & { intervals: number[] }; after: Transform }>(p.windowId, 'zoom', [zoom], {
                expectedMs: zoom.frames * p.frameEstimateMs,
                pollMs: 1000,
                timeoutMs: zoom.frames * p.frameEstimateMs * 4 + 120_000,
            });
            await sleep(1200);
            const envAfter = await recordEnvironment(p.windowId);
            const dump = kitDump(p.windowId);
            const ratio = zoomed.after.k / transformBefore.k;
            const reasons: string[] = [];
            if (check.minScaleRatio !== undefined && ratio < check.minScaleRatio) reasons.push(`ズームが図に効かなかった (正味の倍率の変化 ${ratio.toFixed(4)})`);
            if (check.maxScaleRatio !== undefined && ratio > check.maxScaleRatio) reasons.push(`ズームが図に効かなかった (正味の倍率の変化 ${ratio.toFixed(4)})`);
            return {
                value: {
                    run,
                    stats: zoomed.stats,
                    transformBefore,
                    transformAfter: zoomed.after,
                    ratio,
                    lodDuringZoom: lodShare(dump.wheels.filter((w) => w.tag !== 'jiggle'), dump.toggles),
                    toggles: dump.toggles.length,
                    envBefore,
                    envAfter,
                    psBefore,
                    psAfter: topProcesses(),
                    gpu: gpuUtilization(),
                },
                reasons,
            };
        },
        { invalidLog, prepare: () => preparePage(p) },
    );
    return { ...result.value, attempts: result.attempts };
}

export interface OsGesture {
    // os-wheel に渡す 1 回の縦の量 (px)。正で寄せる
    dy: number;
    count: number;
    intervalMs: number;
    pauseMs?: number;
}

export interface OsZoomRun extends Omit<ZoomRun, 'stats'> {
    stats: Stats & { intervals: number[] };
    trustedWheels: number;
    point: { x: number; y: number };
}

// 頁の点の近くで、図の要素の上ではない点 (ビューポートそのもの) を探す (ノードに乗ると吹き出しが開く)
function emptyPointNear(windowId: number, p: { x: number; y: number }): { x: number; y: number } {
    return evalJson(
        windowId,
        `(function () { const vp = document.querySelector('.mdag-viewport'); for (let r = 0; r <= 400; r += 4) { for (let a = 0; a < 360; a += r === 0 ? 360 : 15) { const x = Math.round(${p.x} + r * Math.cos(a * Math.PI / 180)); const y = Math.round(${p.y} + r * Math.sin(a * Math.PI / 180)); if (document.elementFromPoint(x, y) === vp) return { x, y }; } } return { x: ${p.x}, y: ${p.y} }; })()`,
    );
}

export async function measureOsZoom(
    p: LodPage,
    options: { osWheel: string; map: ScreenMap; parking: { x: number; y: number }; point: { x: number; y: number }; gestures: OsGesture[]; minScaleRatio: number },
    run: number,
    invalidLog: string,
): Promise<OsZoomRun> {
    let screen = { x: 0, y: 0 };
    const result = await guarded(
        `OS のスクロールのズーム ${run} 回目`,
        p.windowId,
        () => ({ windowId: p.windowId, input: 'os', expectedMouse: screen }),
        async () => {
            const point = emptyPointNear(p.windowId, options.point);
            const envBefore = await recordEnvironment(p.windowId);
            const psBefore = topProcesses();
            const transformBefore = kitState(p.windowId).transform;
            runJs(p.windowId, 'window.__lodKit.startFrames()');
            await sleep(200);
            for (const g of options.gestures) {
                screen = toScreen(options.map, point);
                execFileSync(options.osWheel, [String(screen.x), String(screen.y), String(g.dy), String(g.count), String(g.intervalMs)]);
                if (g.pauseMs) await sleep(g.pauseMs);
            }
            await sleep(1200);
            const frames = evalJson<number[]>(p.windowId, 'window.__lodKit.stopFrames()');
            const dump = kitDump(p.windowId);
            const transformAfter = kitState(p.windowId).transform;
            const envAfter = await recordEnvironment(p.windowId);
            const trusted = dump.wheels.filter((w) => w.trusted);
            const reasons: string[] = [];
            if (trusted.length === 0) reasons.push('本物のホイールが頁に届かなかった');
            const ratio = transformAfter.k / transformBefore.k;
            if (ratio < options.minScaleRatio) reasons.push(`ズームが図に効かなかった (正味の倍率の変化 ${ratio.toFixed(4)})`);
            const first = trusted[0]?.t ?? 0;
            const last = trusted.at(-1)?.t ?? 0;
            const startIndex = frames.findIndex((f) => f >= first);
            const endIndex = frames.findIndex((f) => f > last);
            const span = startIndex >= 0 && endIndex > startIndex ? frames.slice(startIndex, endIndex + 1) : [];
            const intervals = span.slice(1).map((f, i) => Math.round((f - (span[i] ?? f)) * 100) / 100);
            return {
                value: {
                    run,
                    stats: { ...frameStats(intervals), intervals },
                    trustedWheels: trusted.length,
                    point,
                    transformBefore,
                    transformAfter,
                    ratio,
                    lodDuringZoom: lodShare(trusted, dump.toggles),
                    toggles: dump.toggles.length,
                    envBefore,
                    envAfter,
                    psBefore,
                    psAfter: topProcesses(),
                    gpu: gpuUtilization(),
                },
                reasons,
            };
        },
        {
            invalidLog,
            prepare: async () => {
                if (insideWindow(p.windowId, mousePosition())) moveMouse(options.parking);
                await preparePage(p);
            },
        },
    );
    moveMouse(options.parking);
    return { ...result.value, attempts: result.attempts };
}

export interface LodShot {
    zoom: { image: string; sha256: string; pixelHash: string; lodBefore: boolean; lodAfter: boolean; togglesDuring: number; transform: Transform } | null;
    settleRedraw: { detachAt: number | null; maxIntervalMs: number | null };
    after: { image: string; sha256: string; pixelHash: string; lod: boolean; transform: Transform } | null;
    attempts: Attempt[];
}

function capture(windowId: number, image: string, raw: string): { image: string; sha256: string; pixelHash: string } {
    capturePage(windowId, { file: image, rawFile: raw });
    return { image, sha256: fileSha256(readFileSync(image)), pixelHash: pixelHash(readPng(image)) };
}

// ズームの操作を続けたまま撮り、止めて外れたあとの 1 コマを測り、止まったあとの絵を撮る (records/lod の lod.ts shots の zoom と after)。
// zoom を付けないときは、頁を置いたまま (ズームしないで) 止まった絵だけを撮る (承認したときの 0.13.0 と切った描き方の after と同じ)
export async function lodShot(p: LodPage, options: { dir: string; name: string; after: boolean; zoom: boolean }): Promise<LodShot> {
    const file = (kind: string): [string, string] => [join(options.dir, `${options.name}-${kind}.png`), join(options.dir, 'raw', `${options.name}-${kind}.window.png`)];
    const result = await guarded(
        `LoD の絵 ${options.name}`,
        p.windowId,
        () => ({ windowId: p.windowId, input: 'none' }),
        async () => {
            let zoom: LodShot['zoom'] | null = null;
            let settle: LodShot['settleRedraw'] = { detachAt: null, maxIntervalMs: null };
            if (options.zoom) {
                runJs(p.windowId, `window.__lodKit.startJiggle(${JIGGLE.x}, ${JIGGLE.y}, ${JIGGLE.dy}, ${JIGGLE.ms})`);
                await sleep(2000);
                const s1 = kitState(p.windowId);
                const shot = capture(p.windowId, ...file('zoom'));
                const s2 = kitState(p.windowId);
                zoom = { ...shot, lodBefore: s1.lod, lodAfter: s2.lod, togglesDuring: s2.toggles - s1.toggles, transform: s2.transform };
                runJs(p.windowId, 'window.__lodKit.stopJiggle(); window.__lodKit.startFrames()');
                await sleep(1500);
                const frames = evalJson<number[]>(p.windowId, 'window.__lodKit.stopFrames()');
                settle = settleRedraw(frames, kitDump(p.windowId).toggles);
            }
            let after: LodShot['after'] = null;
            if (options.after) {
                await callProbe(p.windowId, 'settle', [5], { expectedMs: 5 * p.frameEstimateMs });
                await sleep(1500);
                const shot = capture(p.windowId, ...file('after'));
                const s = kitState(p.windowId);
                after = { ...shot, lod: s.lod, transform: s.transform };
            }
            return { value: { zoom, settleRedraw: settle, after } };
        },
        { invalidLog: join(options.dir, 'invalid', `${options.name}.invalid.json`), prepare: () => preparePage(p) },
    );
    return { zoom: result.value.zoom, settleRedraw: result.value.settleRedraw, after: result.value.after, attempts: result.attempts };
}
