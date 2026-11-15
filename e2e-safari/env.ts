// 計測の環境を記録する部品と、計測の途中に人の入力が混じっていないかを見る部品。
// 記録 (計測の前とあと): 前面のアプリ、ウィンドウの id と寸法、タブの数、devicePixelRatio、何もしていないときの rAF の間隔、uptime、HIDIdleTime、GPU の使用率。
// 人の入力の混じりは、前面のアプリとウィンドウの変化、HIDIdleTime (最後に人が入力してからの時間) の巻き戻り、マウスの動きで見る。
// cliclick と os-wheel で本物の入力を送る区間は、それも HIDIdleTime を 0 に戻すので、前面とウィンドウの一致とマウスが送った終点にあることで見る。
// 乱れた回は無効として記録し、もう 1 度だけやり直す。2 回とも乱れたら EnvironmentWaitError (「環境待ち」。製品の不合格と分ける)。
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { browserApp, bringToFront, callProbe, frontApp, frontSafariWindowId, isInFront, pageSize, sleep, tabCount, windowBounds, type Bounds } from './safari';

export const CLICLICK = '/opt/homebrew/bin/cliclick';

export interface FrameSummary {
    frames: number;
    fps: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
}

export interface EnvironmentRecord {
    time: string;
    frontApp: string;
    safariFrontWindowId: number | null;
    window: { id: number; bounds: Bounds; x: number; y: number; width: number; height: number; tabs: number };
    page: { devicePixelRatio: number; innerWidth: number; innerHeight: number };
    idleFrames: FrameSummary;
    uptime: string;
    hidIdleSeconds: number;
    gpuUtilization: number | null;
}

export class EnvironmentWaitError extends Error {
    override name = 'EnvironmentWaitError';
}

export function hidIdleSeconds(): number {
    const text = execFileSync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(text);
    if (!match?.[1]) throw new Error('ioreg の出力に HIDIdleTime がありません');
    return Number(BigInt(match[1]) / 1_000_000n) / 1000;
}

export function uptimeText(): string {
    return execFileSync('uptime', { encoding: 'utf8' }).trim();
}

// GPU の使用率 (ioreg の IOAccelerator の Device Utilization %)。ほかのアプリの WebKit が GPU を使い続けて fps が落ちたことがあるので、計測の前に残す
export function gpuUtilization(): number | null {
    const text = execFileSync('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const match = /"Device Utilization %"=(\d+)/.exec(text);
    return match?.[1] ? Number(match[1]) : null;
}

export function topProcesses(): string {
    return execFileSync('/bin/sh', ['-c', 'ps -Ao pid,pcpu,comm -r | head -8'], { encoding: 'utf8' }).trim();
}

export function mousePosition(): { x: number; y: number } {
    const [x = NaN, y = NaN] = execFileSync(CLICLICK, ['p:.'], { encoding: 'utf8' }).trim().split(',').map(Number);
    return { x, y };
}

// cliclick の座標。負の値は = を付けないと相対の値として読まれる
export const cliclickPoint = (p: { x: number; y: number }): string => [p.x, p.y].map((v) => (v < 0 ? `=${Math.round(v)}` : String(Math.round(v)))).join(',');

export function moveMouse(p: { x: number; y: number }): void {
    execFileSync(CLICLICK, ['-w', '20', `m:${cliclickPoint(p)}`]);
}

export interface Screen {
    name: string;
    // CG の座標 (主画面の左上が原点、下向き)
    left: number;
    top: number;
    width: number;
    height: number;
    scale: number;
}

// つながった画面の並び。AppKit の座標 (左下が原点、上向き) を CG の座標に直す
export function screens(): Screen[] {
    const json = execFileSync(
        'osascript',
        [
            '-l',
            'JavaScript',
            '-e',
            'ObjC.import("AppKit"); JSON.stringify(ObjC.unwrap($.NSScreen.screens).map(s => ({ name: ObjC.unwrap(s.localizedName), x: s.frame.origin.x, y: s.frame.origin.y, w: s.frame.size.width, h: s.frame.size.height, scale: s.backingScaleFactor })))',
        ],
        { encoding: 'utf8' },
    );
    const list = JSON.parse(json) as Array<{ name: string; x: number; y: number; w: number; h: number; scale: number }>;
    const primary = list[0]?.h ?? 0;
    return list.map((s) => ({ name: s.name, left: s.x, top: primary - (s.y + s.h), width: s.w, height: s.h, scale: s.scale }));
}

const summary = (stats: FrameSummary): FrameSummary => ({ frames: stats.frames, fps: stats.fps, medianMs: stats.medianMs, p95Ms: stats.p95Ms, maxMs: stats.maxMs });

export async function idleFrames(windowId: number, ms = 1000): Promise<FrameSummary> {
    return summary(await callProbe<FrameSummary>(windowId, 'recordFrames', [ms], { expectedMs: ms }));
}

// 何もしていないときの rAF の間隔の中央値がこの範囲なら 60fps とみなす (隠れたウィンドウは WebKit が 30fps に絞る)
export const IDLE_MEDIAN_RANGE: [number, number] = [16, 18];

// ウィンドウを前に出し、何もしていないときの rAF が 60fps であることを確かめる。整わなければ前に出し直す (3 回まで)
export async function ensureFrontAt60(windowId: number, attempts = 3): Promise<{ attempts: number; idle: FrameSummary }> {
    let idle: FrameSummary | null = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        bringToFront(windowId);
        await sleep(500);
        idle = await idleFrames(windowId);
        if (isInFront(windowId) && idle.medianMs >= IDLE_MEDIAN_RANGE[0] && idle.medianMs <= IDLE_MEDIAN_RANGE[1]) return { attempts: attempt, idle };
    }
    throw new EnvironmentWaitError(
        `${attempts} 回前に出しても、何もしていないときの rAF が 60fps になりません (中央値 ${idle?.medianMs}ms、前面 ${frontApp()})`,
    );
}

export async function recordEnvironment(windowId: number, options: { idleMs?: number } = {}): Promise<EnvironmentRecord> {
    const bounds = windowBounds(windowId);
    const size = pageSize(windowId);
    const idle = await idleFrames(windowId, options.idleMs ?? 1000);
    return {
        time: new Date().toISOString(),
        frontApp: frontApp(),
        safariFrontWindowId: frontSafariWindowId(),
        window: { id: windowId, bounds, x: bounds.left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top, tabs: tabCount(windowId) },
        page: size,
        idleFrames: idle,
        uptime: uptimeText(),
        hidIdleSeconds: hidIdleSeconds(),
        gpuUtilization: gpuUtilization(),
    };
}

export function writeJson(file: string, value: unknown): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 4)}\n`);
}

export interface Snapshot {
    at: number;
    frontApp: string;
    safariFrontWindowId: number | null;
    hidIdleSeconds: number;
    mouse: { x: number; y: number };
}

export function snapshot(): Snapshot {
    return { at: Date.now(), frontApp: frontApp(), safariFrontWindowId: frontSafariWindowId(), hidIdleSeconds: hidIdleSeconds(), mouse: mousePosition() };
}

// HIDIdleTime の誤差の許し (秒)。区間の長さ分だけ増えているはずの値が、これより多く足りなければ入力が混じったとみなす
const IDLE_SLACK_SECONDS = 1;

export interface SegmentCheck {
    windowId: number;
    // 'none' は道具が OS の入力を送らない区間 (合成のイベントだけ)。'os' は cliclick か os-wheel で本物の入力を送った区間
    input: 'none' | 'os';
    // input が 'os' のとき、送った最後の点 (画面のポイント)
    expectedMouse?: { x: number; y: number };
}

export function disturbances(before: Snapshot, after: Snapshot, check: SegmentCheck): string[] {
    const reasons: string[] = [];
    for (const [label, s] of [['始め', before] as const, ['終わり', after] as const]) {
        if (s.frontApp !== browserApp()) reasons.push(`${label}の前面のアプリが ${s.frontApp}`);
        if (s.safariFrontWindowId !== check.windowId) reasons.push(`${label}のいちばん前のウィンドウが ${s.safariFrontWindowId} (計測用は ${check.windowId})`);
    }
    if (check.input === 'none') {
        const elapsed = (after.at - before.at) / 1000;
        if (after.hidIdleSeconds + IDLE_SLACK_SECONDS < before.hidIdleSeconds + elapsed) {
            reasons.push(`区間の間に人の入力があった (HIDIdleTime ${before.hidIdleSeconds.toFixed(1)}s → ${after.hidIdleSeconds.toFixed(1)}s、区間 ${elapsed.toFixed(1)}s)`);
        }
        if (after.mouse.x !== before.mouse.x || after.mouse.y !== before.mouse.y) {
            reasons.push(`区間の間にマウスが動いた (${before.mouse.x},${before.mouse.y} → ${after.mouse.x},${after.mouse.y})`);
        }
    } else if (check.expectedMouse && (Math.round(after.mouse.x) !== Math.round(check.expectedMouse.x) || Math.round(after.mouse.y) !== Math.round(check.expectedMouse.y))) {
        reasons.push(`送った終点 ${check.expectedMouse.x},${check.expectedMouse.y} とマウスの位置 ${after.mouse.x},${after.mouse.y} が違う`);
    }
    return reasons;
}

export interface Attempt {
    attempt: number;
    valid: boolean;
    reasons: string[];
    before: Snapshot | null;
    after: Snapshot | null;
}

// 区間を回し、人の入力が混じった回、前面が変わって頁の計測が終わらなかった回 (隠れたウィンドウでは rAF が止まる)、
// 前に出しても 60fps にならなかった回を無効として invalidLog に残し、もう 1 度だけやり直す。2 回とも無効なら EnvironmentWaitError。
// 前面が計測用のウィンドウのままで失敗したときは、乱れではなく道具か頁の誤りとしてそのまま投げる
export async function guarded<T>(
    label: string,
    windowId: number,
    check: (value: T) => SegmentCheck,
    run: () => Promise<{ value: T; reasons?: string[] }>,
    options: { invalidLog: string; prepare?: () => Promise<void> },
): Promise<{ value: T; attempts: Attempt[] }> {
    const attempts: Attempt[] = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            if (options.prepare) await options.prepare();
        } catch (error) {
            if (!(error instanceof EnvironmentWaitError)) throw error;
            attempts.push({ attempt, valid: false, reasons: [`準備で環境が整わなかった: ${error.message}`], before: null, after: null });
            writeJson(options.invalidLog, { label, attempts });
            continue;
        }
        const before = snapshot();
        let result: { value: T; reasons?: string[] } | null = null;
        let failure: string | null = null;
        try {
            result = await run();
        } catch (error) {
            if (error instanceof EnvironmentWaitError) {
                failure = error.message;
            } else {
                const front = frontApp();
                const win = frontSafariWindowId();
                if (front === browserApp() && win === windowId) throw error;
                failure = `区間の途中で前面が ${front} (いちばん前のウィンドウ ${win}) に変わり、頁の計測が終わらなかった (${error instanceof Error ? error.message : String(error)})`;
            }
        }
        const after = snapshot();
        const reasons = result
            ? [...disturbances(before, after, check(result.value)), ...(result.reasons ?? [])]
            : [failure ?? '結果なし', ...disturbances(before, after, { windowId, input: 'none' })];
        attempts.push({ attempt, valid: reasons.length === 0, reasons, before, after });
        if (reasons.length === 0 && result) return { value: result.value, attempts };
        writeJson(options.invalidLog, { label, attempts, value: result?.value ?? null });
    }
    throw new EnvironmentWaitError(`${label} が 2 回とも無効でした (${attempts.map((a) => a.reasons.join('、')).join(' / ')})`);
}

// 人の入力が idleSeconds 秒ないのを待つ (最大 maxWaitMs)。待った秒と、待ち切ったかを返す
export async function waitForHumanIdle(idleSeconds: number, maxWaitMs: number): Promise<{ waitedMs: number; idle: boolean }> {
    const start = Date.now();
    while (hidIdleSeconds() < idleSeconds) {
        if (Date.now() - start > maxWaitMs) return { waitedMs: Date.now() - start, idle: false };
        await sleep(2000);
    }
    return { waitedMs: Date.now() - start, idle: true };
}
