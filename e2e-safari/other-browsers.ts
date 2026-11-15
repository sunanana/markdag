// Chrome (playwright の chromium) と Firefox (playwright の firefox) で、代表の場面を 3 つの描き方で撮る部品 (例 visual/other-browsers)。
// playwright のライブラリで headed のブラウザを直に開く (テストの runner、ポート 5199、test-results/ は使わない。頁は file:// で開く)。
// 撮り方は承認したときと同じ: Chrome は headed の page.screenshot (合成の結果を写す)、Firefox は OS のウィンドウの画像を目印で切り抜く
// (Firefox の page.screenshot は合成の結果を写さない。records/visual-other.md の撮り方の確かめ)。待ちは Safari の場面と同じ。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, type Browser, type Page } from '@playwright/test';
import { colorStats, locatePage } from './capture';
import { fileSha256, pixelHash } from './compare';
import { CLICLICK, cliclickPoint, EnvironmentWaitError, hidIdleSeconds, mousePosition, writeJson } from './env';
import { cropImage, decodePng, readPng, writePng, type Image } from './png';
import { sameTransform, SETTINGS, type Combo, type ComboRun, type Renderer, type Shot, type ShotState } from './scenes';

export type BrowserName = 'chromium' | 'firefox';
const VIEWPORT = { width: 1600, height: 896 };
const DPR = 2;
const HEADED_WINDOW = { left: 1600, top: 80, width: 1640, height: 1100 };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const READY = 'document.readyState === "complete" && window.__mdagProbe && window.__mdagProbe.ready()';

async function probe<T>(page: Page, method: string, args: unknown[], timeoutMs = 120_000): Promise<T> {
    return page.evaluate(
        async ([method, args, timeoutMs]) => {
            const p = (window as unknown as { __mdagProbe: { run(k: string, m: string, a: unknown[]): void; take(k: string): { state: string; value?: unknown; message?: string } | null } }).__mdagProbe;
            const key = `${method}-${Math.random().toString(36).slice(2)}`;
            p.run(key, method, args);
            const start = performance.now();
            for (;;) {
                const r = p.take(key);
                if (r && r.state === 'done') return r.value;
                if (r && r.state === 'error') throw new Error(r.message);
                if (performance.now() - start > timeoutMs) throw new Error(`${method} が ${timeoutMs}ms で終わりません`);
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        },
        [method, args, timeoutMs] as const,
    ) as Promise<T>;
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
        marks: { dvMarkdag: 0, dvChanged: 0 },
    };
})()`;

interface OsWindow {
    id: number;
    pid: number;
    name: string;
    bounds: { X: number; Y: number; Width: number; Height: number };
}

function windowByTitle(title: string): OsWindow {
    const json = execFileSync(
        'osascript',
        [
            '-l',
            'JavaScript',
            '-e',
            'ObjC.import("CoreGraphics"); const arr = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID))); JSON.stringify(arr.filter(w => w.kCGWindowLayer === 0).map(w => ({ id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, name: w.kCGWindowName || "", bounds: w.kCGWindowBounds })))',
        ],
        { encoding: 'utf8' },
    );
    const found = (JSON.parse(json) as OsWindow[]).filter((w) => w.name.includes(title));
    if (found.length !== 1) throw new Error(`題が「${title}」のウィンドウが ${found.length} 個です`);
    return found[0]!;
}

// 自分で起動したブラウザのウィンドウだけを、System Events で動かす (題で探した pid のプロセスの、題を含むウィンドウ)
function setWindowBounds(title: string, bounds: { left: number; top: number; width: number; height: number }): void {
    const w = windowByTitle(title);
    execFileSync('osascript', [
        '-e',
        `tell application "System Events" to tell (first process whose unix id is ${w.pid}) to tell (first window whose name contains ${JSON.stringify(title)})\nset position to {${bounds.left}, ${bounds.top}}\nset size to {${bounds.width}, ${bounds.height}}\nend tell`,
    ]);
}

function chromeTopPixels(image: Image): number {
    for (let y = 0; y < image.height / 2; y += 1) {
        for (let x = 0; x < 16; x += 1) {
            const o = (y * image.width + x) * 4;
            if (Math.abs((image.data[o] ?? 0) - 255) <= 56 && (image.data[o + 1] ?? 0) <= 56 && Math.abs((image.data[o + 2] ?? 0) - 255) <= 56) return y;
        }
    }
    throw new Error('ウィンドウの画像に左上の目印がありません');
}

// headed のウィンドウを、ページの領域とウィンドウの幅がそろい、下の縁がページの下の縁になる大きさに合わせる (目印を縁の帯で探すため)
async function fitWindow(title: string, scratch: string): Promise<{ chromePt: number; window: OsWindow }> {
    const { left, top, width, height } = HEADED_WINDOW;
    setWindowBounds(title, { left, top, width, height });
    await sleep(500);
    mkdirSync(dirname(scratch), { recursive: true });
    execFileSync('screencapture', ['-x', '-o', '-l', String(windowByTitle(title).id), scratch]);
    const chromePt = chromeTopPixels(readPng(scratch)) / DPR;
    setWindowBounds(title, { left, top, width: VIEWPORT.width, height: VIEWPORT.height + chromePt });
    await sleep(500);
    return { chromePt, window: windowByTitle(title) };
}

function shootWindow(title: string, file: string): Image {
    const raw = file.replace(/\.png$/, '.window.png');
    mkdirSync(dirname(file), { recursive: true });
    execFileSync('screencapture', ['-x', '-o', '-l', String(windowByTitle(title).id), raw]);
    const windowImage = readPng(raw);
    const located = locatePage(windowImage, { innerWidth: VIEWPORT.width, innerHeight: VIEWPORT.height, devicePixelRatio: DPR });
    const image = cropImage(windowImage, located.page.left, located.page.top, located.page.width, located.page.height);
    writePng(file, image);
    return image;
}

async function take(page: Page, browser: BrowserName, title: string, file: string, afterStepsMs: number): Promise<Shot> {
    const state = (await page.evaluate(STATE_JS)) as ShotState;
    let image: Image;
    if (browser === 'chromium') {
        const buffer = await page.screenshot({ type: 'png' });
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, buffer);
        image = decodePng(buffer);
    } else {
        image = shootWindow(title, file);
    }
    const located = locatePage(image, { innerWidth: VIEWPORT.width, innerHeight: VIEWPORT.height, devicePixelRatio: DPR });
    if (located.page.left !== 0 || located.page.top !== 0 || located.page.width !== image.width || located.page.height !== image.height) {
        throw new Error(`${file}: 目印の位置 (${JSON.stringify(located.page)}) が画像の全体 (${image.width}x${image.height}) と合いません`);
    }
    if (colorStats(image, Object.values(located.marks)).contentShare < 0.0005) throw new Error(`${file}: 空白の画像です`);
    return { image: file, rawImage: file.replace(/\.png$/, '.window.png'), sha256: fileSha256(readFileSync(file)), pixelHash: pixelHash(image), state, page: located.page, afterStepsMs };
}

interface Guard {
    at: number;
    hidIdleSeconds: number;
    frontPid: number;
    mouse: { x: number; y: number };
}

const frontPid = (): number => Number(execFileSync('osascript', ['-e', 'tell application "System Events" to unix id of first process whose frontmost is true'], { encoding: 'utf8' }).trim());
const guard = (): Guard => ({ at: Date.now(), hidIdleSeconds: hidIdleSeconds(), frontPid: frontPid(), mouse: mousePosition() });

function disturbancesOf(before: Guard, after: Guard, pid: number): string[] {
    const reasons: string[] = [];
    if (before.frontPid !== pid || after.frontPid !== pid) reasons.push(`前面のプロセスが ${before.frontPid} → ${after.frontPid} (計測用のブラウザ ${pid})`);
    const elapsed = (after.at - before.at) / 1000;
    if (after.hidIdleSeconds + 1 < before.hidIdleSeconds + elapsed) reasons.push(`人の入力が混じった (HIDIdleTime ${before.hidIdleSeconds.toFixed(1)}s → ${after.hidIdleSeconds.toFixed(1)}s)`);
    if (before.mouse.x !== after.mouse.x || before.mouse.y !== after.mouse.y) reasons.push('マウスが動いた');
    return reasons;
}

async function runStep(page: Page, step: Combo['steps'][number]): Promise<void> {
    switch (step.op) {
        case 'setTransform':
            await page.evaluate(`window.markdagStandalone.view.setTransform(${JSON.stringify({ x: step.x, y: step.y, k: step.k })})`);
            await probe(page, 'settle', [2]);
            return;
        case 'pan':
            await probe(page, 'pan', [{ x: step.x, y: step.y, stepX: step.stepX, stepY: step.stepY, frames: step.frames, turnEvery: step.turnEvery }]);
            return;
        case 'zoom':
            await probe(page, 'zoom', [{ x: step.x, y: step.y, deltaY: step.deltaY, frames: step.frames, turnEvery: step.turnEvery }]);
            return;
        case 'fold':
            await page.evaluate(`window.markdagStandalone.view.setFolded(${JSON.stringify(step.ids)})`);
            await sleep(step.settleMs);
            await probe(page, 'settle', [2]);
            return;
        case 'popover': {
            const clicked = await page.evaluate(`(function () { const mark = document.querySelector('.mdag-node[data-id="${step.node}"] .mdag-note-mark'); if (!mark) return false; mark.click(); return true; })()`);
            if (!clicked) throw new Error(`ノード ${step.node} に詳細の印 (.mdag-note-mark) がありません`);
            await probe(page, 'settle', [2]);
            return;
        }
        case 'wait':
            await sleep(step.ms);
            return;
        default:
            throw new Error(`Chrome と Firefox の撮影は手順 ${step.op} を扱いません (代表の場面の手順だけ)`);
    }
}

export interface OtherBrowserRun {
    browser: BrowserName;
    version: string;
    window: { chromePt: number; bounds: OsWindow['bounds'] };
    runs: Array<Record<Renderer, ComboRun>>;
}

// 代表の組を 3 つの描き方で撮る。headed のブラウザのウィンドウを 1 つ開いて置き場所と大きさを固定し、組と描き方ごとに同じウィンドウの頁を読み直す
export async function shootOtherBrowser(name: BrowserName, combos: Combo[], pages: Record<Renderer, string>, out: string, log: (line: string) => void): Promise<OtherBrowserRun> {
    const browser: Browser = await (name === 'chromium' ? chromium : firefox).launch({ headless: false });
    const title = `mdag-acceptance-${name}`;
    try {
        const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR, colorScheme: 'light', reducedMotion: 'no-preference' });
        const page = await context.newPage();
        await page.goto(pathToFileURL(pages.improved).href, { timeout: 120_000 });
        await page.waitForFunction(READY, undefined, { timeout: 120_000 });
        await page.evaluate(`document.title = ${JSON.stringify(title)}`);
        await sleep(300);
        await page.bringToFront();
        const fitted = await fitWindow(title, join(out, 'raw', 'fit.window.png'));
        const pid = fitted.window.pid;
        const parking = { x: fitted.window.bounds.X - 40, y: fitted.window.bounds.Y + 400 };
        const result: OtherBrowserRun = { browser: name, version: browser.version(), window: { chromePt: fitted.chromePt, bounds: fitted.window.bounds }, runs: [] };
        for (const combo of combos) {
            const set: Partial<Record<Renderer, ComboRun>> = {};
            for (const renderer of ['improved', 'noComposite', 'baseline'] as const) {
                const started = Date.now();
                const invalid: string[] = [];
                let done: ComboRun | null = null;
                for (let attempt = 1; attempt <= 2 && !done; attempt += 1) {
                    execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
                    await page.bringToFront();
                    const b = windowByTitle(title).bounds;
                    const m = mousePosition();
                    if (m.x >= b.X && m.x <= b.X + b.Width && m.y >= b.Y && m.y <= b.Y + b.Height) execFileSync(CLICLICK, ['-w', '20', `m:${cliclickPoint(parking)}`]);
                    await sleep(300);
                    const before = guard();
                    let failure: string | null = null;
                    let shots: { t0: Shot; t5: Shot } | null = null;
                    try {
                        await page.goto('about:blank');
                        await page.goto(pathToFileURL(pages[renderer]).href, { timeout: 120_000 });
                        await page.waitForFunction(READY, undefined, { timeout: 120_000 });
                        await page.evaluate(`document.title = ${JSON.stringify(title)}`);
                        await probe(page, 'settle', [SETTINGS.afterLoadFrames]);
                        const idle = await probe<{ medianMs: number }>(page, 'recordFrames', [1000]);
                        // 隠れたウィンドウや絞られた描画を見つける確かめ。Firefox は画面の書き換えの速さに合わせて 8ms ほどで回ることがあるので、上の限りだけを見る
                        if (idle.medianMs > 18) throw new Error(`何もしていないときの rAF の間隔の中央値が ${idle.medianMs}ms です`);
                        if (combo.theme === 'dark') await page.evaluate('window.markdagStandalone.view.setOptions({ theme: "dark" })');
                        for (const step of combo.steps) await runStep(page, step);
                        const stepsEnd = Date.now();
                        await probe(page, 'settle', [SETTINGS.beforeCaptureFrames]);
                        await sleep(SETTINGS.beforeCaptureMs);
                        const file = (time: string): string => join(out, renderer, `${combo.id}-${time}.png`);
                        const t0 = await take(page, name, title, file('t0'), Date.now() - stepsEnd);
                        await sleep(SETTINGS.laterCaptureMs);
                        await probe(page, 'settle', [SETTINGS.laterCaptureFrames]);
                        const t5 = await take(page, name, title, file('t5'), Date.now() - stepsEnd);
                        shots = { t0, t5 };
                    } catch (error) {
                        failure = error instanceof Error ? error.message : String(error);
                    }
                    const after = guard();
                    const reasons = disturbancesOf(before, after, pid);
                    if (failure && reasons.length === 0) throw new Error(`${name} ${combo.id} ${renderer}: ${failure}`);
                    if (shots && reasons.length === 0) {
                        done = {
                            comboId: combo.id,
                            renderer,
                            page: pages[renderer],
                            shots,
                            matched: {
                                transform: sameTransform(shots.t0.state.transform, combo.expected),
                                folded: combo.expectedFolded === undefined ? null : JSON.stringify(shots.t0.state.folded) === JSON.stringify(combo.expectedFolded),
                                popover: combo.expectedPopover === undefined ? null : shots.t0.state.popover === combo.expectedPopover,
                            },
                            hover: null,
                            animations: null,
                            startedAt: new Date(started).toISOString(),
                            durationMs: Date.now() - started,
                            host: { uptime: '', gpu: null },
                            attempts: invalid.map((reason, i) => ({ attempt: i + 1, valid: false, reasons: [reason], before: null, after: null })),
                        };
                        break;
                    }
                    invalid.push([failure, ...reasons].filter(Boolean).join('、'));
                    writeJson(join(out, 'invalid', `${combo.id}-${renderer}-${attempt}.invalid.json`), { combo: combo.id, renderer, attempt, failure, reasons, before, after });
                }
                if (!done) throw new EnvironmentWaitError(`${name} ${combo.id} ${renderer} が 2 回とも乱れました (${invalid.join(' / ')})`);
                set[renderer] = done;
                log(`  ${name} ${combo.id} ${renderer}: t0 ${done.shots.t0.sha256.slice(0, 10)} (${done.durationMs}ms)`);
            }
            result.runs.push(set as Record<Renderer, ComboRun>);
        }
        return result;
    } finally {
        await browser.close();
    }
}
