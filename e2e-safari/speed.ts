// 速さの計測 (パンと本物のドラッグ)。1 回ごとに頁を読み直し、始めの表示の位置に置き、10 フレーム待ち、前に出して 60fps を確かめてから測る。
// パンは頁の中の合成のイベント (probe.ts の pan)、ドラッグは cliclick の本物の入力で、recordFrames(watchInput) が本物の mousedown と mouseup から
// 300ms の間に始まったフレームの最長の間隔を出す (records/baseline/conditions.json の speed の rules と同じ)。
// 計測の前とあとに環境の記録と CPU の上位を残す。人の入力や前面の変化が混じった回と、操作が図に効かなかった回は無効にして 1 度だけやり直す。
import { join } from 'node:path';
import { capturePage } from './capture';
import { estimateDragMs, screenMapOf, sendDrag, type DragPlan, type SentDrag } from './drag';
import { ensureFrontAt60, guarded, mousePosition, moveMouse, recordEnvironment, topProcesses, type Attempt, type EnvironmentRecord } from './env';
import { callProbe, evalJson, navigate, runJs, sleep, waitForProbe } from './safari';
import { insideWindow, type Transform } from './scenes';

export interface PanSpec {
    x: number;
    y: number;
    stepX: number;
    stepY: number;
    frames: number;
    turnEvery?: number;
}

export interface FrameStats {
    frames: number;
    durationMs: number;
    fps: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
    over33: number;
    intervals: number[];
    inputs?: Array<{ type: string; at: number; maxIntervalMs: number }>;
}

export interface SpeedRun {
    run: number;
    stats: FrameStats;
    transformBefore: Transform | null;
    transformAfter: Transform | null;
    effect: string;
    drag: SentDrag | null;
    envBefore: EnvironmentRecord;
    envAfter: EnvironmentRecord;
    psBefore: string;
    psAfter: string;
    attempts: Attempt[];
}

const transformOf = (windowId: number): Transform | null => evalJson<Transform | null>(windowId, 'window.__mdagProbe.transform()');

const close = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;

// 正味の移動。turnEvery ごとに向きを変えるので、向きごとのフレーム数の差だけ進む
export function netPan(spec: PanSpec): { x: number; y: number } {
    let direction = 1;
    let x = 0;
    let y = 0;
    for (let frame = 0; frame < spec.frames; frame += 1) {
        if (spec.turnEvery && frame > 0 && frame % spec.turnEvery === 0) direction = -direction;
        x += spec.stepX * direction;
        y += spec.stepY * direction;
    }
    return { x: Math.round(x), y: Math.round(y) };
}

export interface SpeedPage {
    windowId: number;
    page: string;
    start: Transform;
    frameEstimateMs: number;
    parking: { x: number; y: number };
}

async function prepare(p: SpeedPage, settleFrames: number, mouseOutside: boolean): Promise<void> {
    if (mouseOutside && insideWindow(p.windowId, mousePosition())) moveMouse(p.parking);
    navigate(p.windowId, p.page);
    await waitForProbe(p.windowId);
    runJs(p.windowId, `window.markdagStandalone.view.setTransform(${JSON.stringify(p.start)}); "ok"`);
    await callProbe(p.windowId, 'settle', [settleFrames], { expectedMs: settleFrames * p.frameEstimateMs, pollMs: 500 });
    await ensureFrontAt60(p.windowId);
}

// 図が落ち着いて transform が 2 回続けて同じになるまで待って読む (cliclick のパンの終わり)
async function settledTransform(windowId: number): Promise<Transform | null> {
    let current = transformOf(windowId);
    for (let i = 0; i < 10; i += 1) {
        await callProbe(windowId, 'settle', [3], { expectedMs: 60 });
        const next = transformOf(windowId);
        if (JSON.stringify(next) === JSON.stringify(current)) break;
        current = next;
    }
    return current;
}

export async function measurePan(p: SpeedPage, spec: PanSpec, run: number, invalidLog: string): Promise<SpeedRun> {
    const result = await guarded(
        `パン ${run} 回目`,
        p.windowId,
        () => ({ windowId: p.windowId, input: 'none' }),
        async () => {
            const psBefore = topProcesses();
            const envBefore = await recordEnvironment(p.windowId);
            const transformBefore = transformOf(p.windowId);
            const expectedMs = spec.frames * p.frameEstimateMs;
            const measured = await callProbe<{ stats: FrameStats }>(p.windowId, 'pan', [spec], { expectedMs, pollMs: 1000, timeoutMs: expectedMs * 4 + 120_000 });
            await callProbe(p.windowId, 'settle', [2], { expectedMs: 2 * p.frameEstimateMs });
            const transformAfter = transformOf(p.windowId);
            const envAfter = await recordEnvironment(p.windowId);
            const net = netPan(spec);
            const moved = transformBefore && transformAfter ? { x: transformAfter.x - transformBefore.x, y: transformAfter.y - transformBefore.y } : null;
            const matched = moved !== null && close(moved.x, net.x, 2) && close(moved.y, net.y, 2) && transformAfter?.k === transformBefore?.k;
            const effect = `正味の移動 ${moved ? `${moved.x.toFixed(2)},${moved.y.toFixed(2)}` : 'なし'} (期待 ${net.x},${net.y})、倍率 ${transformBefore?.k} → ${transformAfter?.k}`;
            return {
                value: { run, stats: measured.stats, transformBefore, transformAfter, effect, drag: null, envBefore, envAfter, psBefore, psAfter: topProcesses() },
                reasons: matched ? [] : [`操作が図に効かなかった: ${effect}`],
            };
        },
        { invalidLog, prepare: () => prepare(p, 10, true) },
    );
    return { ...result.value, attempts: result.attempts };
}

export async function measureDrag(p: SpeedPage, plan: DragPlan, run: number, invalidLog: string, mapShot: string): Promise<SpeedRun> {
    const result = await guarded(
        `ドラッグ ${run} 回目`,
        p.windowId,
        (value: { drag: SentDrag | null }) => ({ windowId: p.windowId, input: 'os', expectedMouse: value.drag?.screenTo }),
        async () => {
            const psBefore = topProcesses();
            const envBefore = await recordEnvironment(p.windowId);
            const map = screenMapOf(p.windowId, capturePage(p.windowId, { file: mapShot }));
            const transformBefore = transformOf(p.windowId);
            const recordMs = estimateDragMs(plan) + 1500;
            const frames = callProbe<FrameStats>(p.windowId, 'recordFrames', [recordMs, true], { expectedMs: recordMs, pollMs: 500 });
            await sleep(100);
            const drag = sendDrag(map, plan);
            const stats = await frames;
            const transformAfter = await settledTransform(p.windowId);
            const envAfter = await recordEnvironment(p.windowId);
            const psAfter = topProcesses();
            const moved = transformBefore && transformAfter ? { x: transformAfter.x - transformBefore.x, y: transformAfter.y - transformBefore.y } : null;
            const expected = { x: plan.to.x - plan.from.x, y: plan.to.y - plan.from.y };
            const inputs = stats.inputs ?? [];
            const delivered = inputs.some((input) => input.type === 'mousedown') && inputs.some((input) => input.type === 'mouseup');
            const matched = moved !== null && close(moved.x, expected.x, 2) && close(moved.y, expected.y, 2) && delivered;
            const effect = `移動 ${moved ? `${moved.x.toFixed(2)},${moved.y.toFixed(2)}` : 'なし'} (期待 ${expected.x},${expected.y})、頁に届いた本物の入力 ${inputs.map((input) => input.type).join(',') || 'なし'}`;
            return { value: { run, stats, transformBefore, transformAfter, effect, drag, envBefore, envAfter, psBefore, psAfter }, reasons: matched ? [] : [`操作が図に効かなかった: ${effect}`] };
        },
        { invalidLog, prepare: () => prepare(p, 10, true) },
    );
    return { ...result.value, attempts: result.attempts };
}

// 押した直後と離した直後の最長フレーム (本物の mousedown / mouseup から 300ms の間に始まったフレーム)
export function pressRelease(stats: FrameStats): { press: number | null; release: number | null } {
    const inputs = stats.inputs ?? [];
    const press = inputs.filter((i) => i.type === 'mousedown').map((i) => i.maxIntervalMs);
    const release = inputs.filter((i) => i.type === 'mouseup').map((i) => i.maxIntervalMs);
    return { press: press.length ? Math.max(...press) : null, release: release.length ? Math.max(...release) : null };
}

export const runDir = (dir: string, name: string): string => join(dir, name);
