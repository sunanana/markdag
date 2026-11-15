// Safari の受け入れの入口 (npm run test:safari)。速さの例 14 個と見た目の例 25 個 (testdata/acceptance/pan-zoom-perf/) を回して判定し、
// 結果を出力の置き場 (--out。既定は Git で追跡しない docs/ignore/feature/pan-zoom-perf/records/runs/ の下) に残す。使い方と前提は README.md。
// 流れ: 前提の確かめ (入力、画面の並び、ほかのセッションの playwright) → ビルド (npm run build → cargo build -p markdag-cli --release) →
// 今のビルドで測る頁を作る → 道具の自己確認 (G1。通らなければ全部を失敗にする) → 例を順に回す → 計測用のウィンドウとアプリを閉じ、前面とマウスを戻す → 結果の表。
// 環境待ちになった例が出たら、そこで止めて (残りは未実行) 結果の表を書く。
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileSha256 } from './compare';
import { CLICLICK, gpuUtilization, hidIdleSeconds, mousePosition, moveMouse, screens, uptimeText, waitForHumanIdle, writeJson } from './env';
import { loadExamples, type Example } from './examples';
import { ORDER, resultFile, runExample, type Browsers, type ExampleResult, type Pages, type RunContext } from './handlers';
import { INPUTS, loadAcceptedImages, loadG2Variants, PLAN, rel, requireInputs, verifyBaselineHashes } from './inputs';
import type { LodShot } from './lod';
import { APP_CSS, buildBlankPage, buildPage, exportHtml, NO_COMPOSITE_CSS, REPO, TOOL_DIR, type AppName } from './page';
import { countLine, writeSummary } from './report';
import { activateApp, closeWindow, DEFAULT_WINDOW, frontApp, openWindow, safariWindowIds, waitForProbe } from './safari';
import { makeScreenMap, type ComboRun, type Renderer, type SceneContext } from './scenes';
import { runSelfCheck } from './self-check';
import * as wk from './wkwebview';

// ---- 引数 ----

function flag(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const OUT = resolve(flag('out') ?? join(PLAN, 'records/runs', `safari-acceptance-${stamp}`));
const ONLY = flag('only')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const NO_BUILD = process.argv.includes('--no-build');
// マウスの置き場所 (外部の画面の上で、計測用のウィンドウの外)
const PARKING = { x: 3400, y: 1300 };

mkdirSync(join(OUT, 'logs'), { recursive: true });
const LOG = join(OUT, 'run.log');
function log(line: string): void {
    console.log(line);
    appendFileSync(LOG, `${line}\n`);
}

const sh = (command: string, args: string[], logFile: string): { ok: boolean; status: number | null } => {
    const result = spawnSync(command, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    writeFileSync(join(OUT, 'logs', logFile), `$ ${command} ${args.join(' ')}\n${result.stdout ?? ''}\n${result.stderr ?? ''}\nexit ${result.status}\n`);
    return { ok: result.status === 0, status: result.status };
};

const git = (args: string[]): string => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function hostRecord(label: string): void {
    writeFileSync(join(OUT, 'logs', `host-${label}.txt`), `${new Date().toISOString()}\n${uptimeText()}\nGPU の使用率 ${gpuUtilization()}%\nHIDIdleTime ${hidIdleSeconds()}s\n前面 ${frontApp()}\nSafari の見えているウィンドウ ${safariWindowIds().join(', ')}\n`);
}

// ---- 前提 ----

async function waitOtherPlaywright(): Promise<void> {
    const start = Date.now();
    for (;;) {
        const found = spawnSync('pgrep', ['-fl', 'bin/playwright test'], { encoding: 'utf8' }).stdout.trim();
        writeFileSync(join(OUT, 'logs', 'pgrep-playwright.txt'), `${new Date().toISOString()}\n${found}\n`);
        if (found === '') return;
        if (Date.now() - start > 30 * 60_000) throw new Error(`別のセッションの playwright が 30 分たっても終わりません (${found})`);
        log(`別のセッションの playwright が動いているので待つ: ${found}`);
        await new Promise((r) => setTimeout(r, 30_000));
    }
}

function checkScreens(): string[] {
    const list = screens();
    writeJson(join(OUT, 'logs', 'screens.json'), list);
    const external = list.find((s) => s.left === 1512 && s.top === 0 && s.width === 3008 && s.height === 1692 && s.scale === 2);
    return external ? [] : [`外部の画面 (CG の座標 x 1512〜4520、y 0〜1692、倍率 2) が見つかりません (${list.map((s) => `${s.name} ${s.left},${s.top} ${s.width}x${s.height} 倍率 ${s.scale}`).join(' / ')})`];
}

// ---- 測る頁 ----

async function buildPages(): Promise<{ pages: Pages; noMarks: string; blank: string; record: unknown }> {
    const dir = join(OUT, 'pages');
    const exported = exportHtml(INPUTS.document.path, join(dir, 'keycloak-go-plan.html'));
    const html = exported.file;
    const improved = await buildPage({ html, out: join(dir, 'improved.html') });
    const noComposite = await buildPage({ html, out: join(dir, 'no-composite.html'), css: [NO_COMPOSITE_CSS] });
    const zuCursor = await buildPage({ html, out: join(dir, 'zu-cursor.html'), zu: true });
    const noMarks = await buildPage({ html, out: join(dir, 'no-marks.html'), marks: false });
    const blank = await buildBlankPage({ out: join(dir, 'blank.html') });
    const apps = {} as Record<AppName, Record<Renderer, string>>;
    const appRecords: unknown[] = [];
    for (const name of Object.keys(APP_CSS) as AppName[]) {
        const app = APP_CSS[name];
        const js = app.js ? [app.js] : [];
        const built = {
            improved: await buildPage({ html, out: join(dir, `${name}-improved.html`), css: [app.css], js, zu: app.zu }),
            noComposite: await buildPage({ html, out: join(dir, `${name}-no-composite.html`), css: [app.css, NO_COMPOSITE_CSS], js, zu: app.zu }),
            baseline: await buildPage({ html: INPUTS.baselineHtml.path, out: join(dir, `${name}-baseline.html`), css: [app.css], js, zu: app.zu }),
        };
        apps[name] = { improved: built.improved.file, noComposite: built.noComposite.file, baseline: built.baseline.file };
        appRecords.push({ name, ...built });
    }
    const pages: Pages = { improved: improved.file, noComposite: noComposite.file, baseline: INPUTS.baselinePage.path, zuCursor: zuCursor.file, apps };
    const record = { exported, improved, noComposite, zuCursor, noMarks, blank, baseline: { file: INPUTS.baselinePage.path, sha256: fileSha256(readFileSync(INPUTS.baselinePage.path)) }, apps: appRecords };
    writeJson(join(dir, 'pages.json'), record);
    return { pages, noMarks: noMarks.file, blank: blank.file, record };
}

function buildBinaries(needed: { osWheel: boolean; wk: boolean }): { osWheel: string | null; wkApp: string | null } {
    const dir = join(OUT, 'bin');
    mkdirSync(dir, { recursive: true });
    let osWheel: string | null = null;
    let wkApp: string | null = null;
    if (needed.osWheel) {
        osWheel = join(dir, 'os-wheel');
        execFileSync('swiftc', ['-O', '-o', osWheel, join(TOOL_DIR, 'os-wheel.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
    if (needed.wk) wkApp = wk.buildApp(join(TOOL_DIR, 'wkwebview-app'), dir, (line) => appendFileSync(join(OUT, 'logs', 'wkwebview-build.txt'), line));
    return { osWheel, wkApp };
}

// ---- 計測用のウィンドウ ----

class SessionBrowsers implements Browsers {
    private safariCtx: SceneContext | null = null;
    private wkCtx: SceneContext | null = null;

    constructor(
        private readonly pages: Pages,
        private readonly cache: Map<string, ComboRun>,
        private readonly wkApp: () => string,
    ) {}

    private context(browser: string, windowId: number, map: SceneContext['map']): SceneContext {
        return {
            browser,
            windowId,
            map,
            parking: PARKING,
            shotDir: join(OUT, 'shots'),
            pageFor: (app, renderer) => (app ? this.pages.apps[app][renderer] : this.pages[renderer]),
            cache: this.cache,
            log,
        };
    }

    async safari(): Promise<SceneContext> {
        if (this.wkCtx) await this.closeWkWebView();
        if (this.safariCtx && safariWindowIds().includes(this.safariCtx.windowId)) return this.safariCtx;
        const windowId = await openWindow(this.pages.improved, DEFAULT_WINDOW);
        log(`Safari の計測用のウィンドウ ${windowId} を開いた (${DEFAULT_WINDOW.left}, ${DEFAULT_WINDOW.top}、ページの領域 ${DEFAULT_WINDOW.width}x${DEFAULT_WINDOW.height})`);
        await waitForProbe(windowId);
        const map = await makeScreenMap(windowId, join(OUT, 'shots', 'safari', 'raw', `map-${windowId}.png`));
        this.safariCtx = this.context('safari', windowId, map);
        return this.safariCtx;
    }

    async closeSafari(): Promise<void> {
        if (!this.safariCtx) return;
        const id = this.safariCtx.windowId;
        this.safariCtx = null;
        await closeWindow(id);
        log(`Safari の計測用のウィンドウ ${id} を閉じた`);
    }

    async wkwebview(): Promise<SceneContext> {
        await this.closeSafari();
        if (this.wkCtx) return this.wkCtx;
        wk.useWkWebView(this.wkApp());
        wk.quitLeftover();
        const windowId = await openWindow(this.pages.improved, DEFAULT_WINDOW);
        log(`確認用の WKWebView のアプリを開いた (ウィンドウ ${windowId}、WebKit ${wk.info().webKitVersion})`);
        await waitForProbe(windowId);
        const map = await makeScreenMap(windowId, join(OUT, 'shots', 'wkwebview', 'raw', `map-${windowId}.png`));
        this.wkCtx = this.context('wkwebview', windowId, map);
        return this.wkCtx;
    }

    async closeWkWebView(): Promise<void> {
        if (!wk.enabled()) return;
        const id = this.wkCtx?.windowId;
        this.wkCtx = null;
        try {
            if (id !== undefined) await closeWindow(id);
            wk.quitLeftover();
        } finally {
            wk.useWkWebView(null);
        }
        log('確認用の WKWebView のアプリを閉じた');
    }

    async closeAll(): Promise<void> {
        await this.closeWkWebView();
        await this.closeSafari();
    }
}

// ---- 入口 ----

function failAll(ids: string[], verdict: '失敗' | '環境待ち', reason: string): void {
    const now = new Date().toISOString();
    for (const id of ids) {
        const result: ExampleResult = { id, verdict, reasons: [reason], summary: '', numbers: {}, images: [], crops: [], detail: null, env: { before: null, after: null }, invalidAttempts: 0, notes: [], startedAt: now, durationMs: 0, runAt: now };
        writeJson(resultFile(OUT, id), result);
    }
}

function runRecords(): unknown[] {
    const dir = join(OUT, 'runs');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => {
            const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
            return { startedAt: r.startedAt, endedAt: r.endedAt, only: r.only, selfCheck: (r.selfCheck as { pass?: boolean } | undefined)?.pass ?? null, stopped: r.stopped ?? null, examples: (r.examples as string[] | undefined)?.length ?? 0 };
        });
}

async function main(): Promise<number | (() => number)> {
    const startedAt = new Date();
    log(`Safari の受け入れ: ${startedAt.toISOString()}、置き場 ${OUT}`);
    writeFileSync(join(OUT, 'logs', `uptime-start-${stamp}.txt`), `${uptimeText()}\n`);
    hostRecord(`start-${stamp}`);
    const runRecord: Record<string, unknown> = { startedAt: startedAt.toISOString(), only: ONLY ?? null, argv: process.argv.slice(2) };
    const runFile = join(OUT, 'runs', `${stamp}.json`);
    const { examples, problems } = loadExamples();
    const byId = new Map(examples.map((e) => [e.id, e]));
    const unknown = (ONLY ?? []).filter((id) => !byId.has(id));
    if (unknown.length > 0) {
        log(`知らない例: ${unknown.join('、')}`);
        return 1;
    }
    const selected: Example[] = (ONLY ? ONLY : ORDER).map((id) => byId.get(id)).filter((e): e is Example => e !== undefined);
    for (const e of examples) if (!ONLY && !ORDER.includes(e.id)) selected.push(e);
    runRecord.examples = selected.map((e) => e.id);
    const ids = selected.map((e) => e.id);

    const finish = (stopped: string | null): number => {
        runRecord.endedAt = new Date().toISOString();
        runRecord.stopped = stopped;
        writeJson(runFile, runRecord);
        writeFileSync(join(OUT, 'logs', `uptime-end-${stamp}.txt`), `${uptimeText()}\n`);
        hostRecord(`end-${stamp}`);
        const summary = writeSummary(OUT, examples, ORDER, runRecords());
        const mine = ids.map((id) => summary.results.find((r) => r.id === id)!);
        const counts = Object.fromEntries(['通過', '失敗', '判断待ち', '環境待ち', '測れない', '未実行'].map((v) => [v, mine.filter((r) => r.verdict === v).length])) as Parameters<typeof countLine>[0];
        const passed = mine.length > 0 && mine.every((r) => r.verdict === '通過' || (r.verdict === '測れない' && r.id === 'visual/dpr-1')) && problems.length === 0;
        log(`結果の表: ${join(OUT, 'summary.md')}`);
        log(`この回の ${ids.length} 例: ${countLine(counts, ids.length)}。置き場の全部: ${countLine(summary.counts, summary.total)}`);
        return passed ? 0 : 1;
    };

    // 前提
    try {
        if (problems.length > 0) throw new Error(`例の置き場が承認したときと違います: ${problems.join('、')}`);
        requireInputs();
        const hashes = verifyBaselineHashes();
        writeJson(join(OUT, 'logs', 'baseline-hashes.json'), hashes);
        const bad = hashes.filter((h) => !h.ok);
        if (bad.length > 0 || hashes.length < 4) throw new Error(`0.13.0 の基準のハッシュが合いません: ${bad.map((h) => `${h.path} (${h.actual?.slice(0, 12)} / 期待 ${h.expected.slice(0, 12)})`).join('、') || '記録の行が足りません'}`);
        if (!existsSync(CLICLICK)) throw new Error(`${CLICLICK} がありません (本物のマウスの入力を送るのに使う)`);
        const screenProblems = checkScreens();
        if (screenProblems.length > 0) {
            failAll(ids, '環境待ち', screenProblems.join('、'));
            return finish(`画面の並び: ${screenProblems.join('、')}`);
        }
        await waitOtherPlaywright();
    } catch (error) {
        const reason = `前提が整っていない: ${error instanceof Error ? error.message : String(error)}`;
        log(reason);
        failAll(ids, '失敗', reason);
        return finish(reason);
    }

    // ビルド
    runRecord.git = { head: git(['rev-parse', 'HEAD']).trim(), status: git(['status', '--porcelain']), srcDiffStat: git(['diff', '--stat', 'src/']), srcDiffSha256: fileSha256(Buffer.from(git(['diff', 'src/']))) };
    if (!NO_BUILD) {
        log('npm run build');
        const npm = sh('npm', ['run', 'build'], 'npm-build.txt');
        log('cargo build -p markdag-cli --release');
        const cargo = npm.ok ? sh('cargo', ['build', '-p', 'markdag-cli', '--release'], 'cargo-build.txt') : { ok: false, status: null };
        runRecord.build = { npm, cargo };
        if (!npm.ok || !cargo.ok) {
            const reason = `ビルドが通らない (npm ${npm.status}、cargo ${cargo.status}。logs/npm-build.txt、logs/cargo-build.txt)`;
            log(reason);
            failAll(ids, '失敗', reason);
            return finish(reason);
        }
    } else {
        runRecord.build = 'ビルドを飛ばした (--no-build)';
    }
    runRecord.dist = ['dist/markdag.core.iife.js', 'dist/style.css', 'dist/markdag.wasm', 'target/release/markdag'].map((p) => ({ path: p, sha256: existsSync(join(REPO, p)) ? fileSha256(readFileSync(join(REPO, p))) : null }));

    const restore = { app: frontApp(), mouse: mousePosition(), windows: safariWindowIds() };
    runRecord.restore = restore;
    writeJson(join(OUT, 'logs', `restore-${stamp}.json`), restore);
    const cache = new Map<string, ComboRun>();
    let browsers: SessionBrowsers | null = null;
    let stopped: string | null = null;
    // 計測用のウィンドウを閉じ、前面とマウスを戻してから結果の表を書く (finally のあとで呼ぶ)
    const finishAfterCleanup = (): number => finish(stopped);
    try {
        const built = await buildPages();
        runRecord.pages = built.record;
        log(`測る頁: ${rel(join(OUT, 'pages'))} (今のビルドの単体の HTML ${(built.record as { exported: { sha256: string } }).exported.sha256.slice(0, 12)}…)`);
        const accepted = loadAcceptedImages();
        writeJson(join(OUT, 'accepted-index.json'), accepted);
        log(`許した改善後の画像: ${accepted.length} 枚 (置き場で見つかった ${accepted.filter((a) => a.file).length})`);
        const g2Variants = loadG2Variants();
        log(`G2 の 0.13.0 の揺れの記録: ${g2Variants.length} 枚 (${[...new Set(g2Variants.map((v) => `${v.browser} ${v.combo}`))].join('、') || 'なし'})`);
        const bins = buildBinaries({ osWheel: ids.some((id) => id === 'speed/zoom-os-wheel' || id === 'visual/long-ops'), wk: ids.some((id) => id === 'speed/wkwebview' || id === 'visual/other-browsers') });
        runRecord.bins = bins;
        browsers = new SessionBrowsers(built.pages, cache, () => {
            if (!bins.wkApp) throw new Error('確認用の WKWebView のアプリをビルドしていません');
            return bins.wkApp;
        });
        const mouse = mousePosition();
        if (mouse.x >= 1500 && mouse.x <= 3300 && mouse.y >= 0 && mouse.y <= 1100) moveMouse(PARKING);

        // 道具の自己確認 (G1)
        log('道具の自己確認 (G1)');
        const scene = await browsers.safari();
        const check = await runSelfCheck(scene.windowId, { improved: built.pages.improved, noComposite: built.pages.noComposite, baseline: built.pages.baseline, noMarks: built.noMarks, blank: built.blank }, join(OUT, 'self-check', stamp));
        runRecord.selfCheck = { pass: check.pass, items: check.items };
        for (const item of check.items) {
            log(`  ${item.pass ? 'OK' : 'NG'} ${item.name}`);
            for (const line of item.lines) log(`     ${line}`);
        }
        if (!check.pass) {
            stopped = `道具の自己確認 (G1) が通らない (${check.items.filter((i) => !i.pass).map((i) => i.name).join('、')})`;
            failAll(ids, '失敗', stopped);
            return finishAfterCleanup;
        }

        const ctx: RunContext = {
            out: OUT,
            pages: built.pages,
            accepted,
            g2Variants,
            examples: byId,
            browsers,
            osWheel: () => {
                if (!bins.osWheel) throw new Error('os-wheel をビルドしていません');
                return bins.osWheel;
            },
            parking: PARKING,
            lodCache: new Map<string, LodShot>(),
            log,
        };
        for (const example of selected) {
            const idle = await waitForHumanIdle(5, 60_000);
            const m = mousePosition();
            if (m.x >= 1500 && m.x <= 3300 && m.y >= 0 && m.y <= 1100) moveMouse(PARKING);
            log(`${example.id} を回す${idle.waitedMs > 0 ? ` (人の入力がなくなるのを ${Math.round(idle.waitedMs / 1000)} 秒待った)` : ''}`);
            const result = await runExample(ctx, example, join(OUT, 'examples', example.id));
            writeJson(resultFile(OUT, example.id), result);
            log(`  [${result.verdict}] ${example.id}: ${result.summary}${result.reasons.length > 0 ? ` / ${result.reasons.slice(0, 3).join(' / ')}` : ''} (${Math.round(result.durationMs / 1000)} 秒)`);
            if (result.verdict === '環境待ち') {
                stopped = `${example.id} が環境待ち: ${result.reasons.join(' / ')}`;
                log(`環境待ちで止める (残りは未実行): ${stopped}`);
                break;
            }
        }
        return finishAfterCleanup;
    } catch (error) {
        const reason = `道具が止まった: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
        log(reason);
        const done = new Set(ids.filter((id) => existsSync(resultFile(OUT, id)) && (JSON.parse(readFileSync(resultFile(OUT, id), 'utf8')) as ExampleResult).runAt >= startedAt.toISOString()));
        failAll(ids.filter((id) => !done.has(id)), '失敗', reason.split('\n')[0] ?? reason);
        stopped = reason.split('\n')[0] ?? reason;
        return finishAfterCleanup;
    } finally {
        try {
            await browsers?.closeAll();
        } catch (error) {
            log(`計測用のウィンドウを閉じられませんでした: ${error instanceof Error ? error.message : String(error)}`);
        }
        try {
            wk.useWkWebView(null);
            moveMouse(restore.mouse);
            activateApp(restore.app);
        } catch (error) {
            log(`前面のアプリかマウスの位置を戻せませんでした: ${error instanceof Error ? error.message : String(error)}`);
        }
        const windows = safariWindowIds();
        log(`後片付け: ユーザーの Safari のウィンドウ ${restore.windows.join(', ') || 'なし'} は ${restore.windows.every((w) => windows.includes(w)) ? '残っている' : '欠けている'} (今 ${windows.join(', ') || 'なし'})`);
        runRecord.cleanup = { windowsAfter: windows, kept: restore.windows.every((w) => windows.includes(w)) };
    }
}

main().then(
    (code) => {
        process.exitCode = typeof code === 'function' ? code() : code;
    },
    (error: unknown) => {
        log(`道具が止まった: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
        process.exitCode = 1;
    },
);
