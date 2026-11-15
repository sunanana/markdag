// 例ごとの回し方と判定。例の名前ごとに、expect.yaml の conditions (表示の位置、操作、テーマ) で描いて測り、expect の線で判定する。
// 判定: 通過 / 失敗 (製品の不合格か、道具と例の食い違い) / 判断待ち (見た目が U4 の線を超え、許した画像とも違う) /
// 環境待ち (人の入力、前面の変化、60fps にならないなどで 2 回とも無効。製品の不合格と分ける) / 測れない (このマシンで測れない例)。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareFiles, fileSha256, TOOLBAR_SHADOW_ROWS, windowExcludedDiff } from './compare';
import { readPng } from './png';
import { type DragPlan } from './drag';
import { EnvironmentWaitError, recordEnvironment, screens, type EnvironmentRecord } from './env';
import { atLeast, atMostMs, ExpectationError, expectKeys, g2Rule, isSha256, section, stringList, u4Rule, type Example } from './examples';
import { fromRepo, INPUTS, RECORDS, rel, requireFile, type AcceptedImage, type G2Variant } from './inputs';
import { judgeCombo, numbersOf, verdictOfRows, type PairNumbers, type Verdict, type VisualRow } from './judge';
import { lodShot, measureOsZoom, measureZoom, type LodPage, type LodShot, type OsGesture, type ZoomSpec } from './lod';
import { DEFAULT_WEIGHTS, runHunt, type HuntSummary, type Weights } from './long-ops';
import { shootOtherBrowser } from './other-browsers';
import type { AppName } from './page';
import { captureCombo, RENDERERS, sameTransform, type Combo, type ComboRun, type Renderer, type SceneContext, type Step, type Transform } from './scenes';
import { measureDrag, measurePan, pressRelease, type PanSpec, type SpeedRun } from './speed';

export interface ExampleResult {
    id: string;
    verdict: Verdict;
    reasons: string[];
    // 結果の表に載せる 1 行の数値
    summary: string;
    numbers: Record<string, unknown>;
    images: string[];
    crops: string[];
    detail: unknown;
    env: { before: EnvironmentRecord | null; after: EnvironmentRecord | null };
    invalidAttempts: number;
    notes: string[];
    // 合否には使わない参考の数値 (結果の表の「参考」の節に載せる)
    references?: string[];
    startedAt: string;
    durationMs: number;
    runAt: string;
}

export interface Pages {
    improved: string;
    noComposite: string;
    baseline: string;
    zuCursor: string;
    apps: Record<AppName, Record<Renderer, string>>;
}

// 計測用のウィンドウの持ち方。Safari の計測用のウィンドウを開いた状態で場面の部品を返す / 閉じる、確認用の WKWebView のアプリに切り替える
export interface Browsers {
    safari(): Promise<SceneContext>;
    closeSafari(): Promise<void>;
    wkwebview(): Promise<SceneContext>;
    closeWkWebView(): Promise<void>;
}

export interface RunContext {
    out: string;
    pages: Pages;
    accepted: AcceptedImage[];
    // G2 の 0.13.0 の揺れの記録 (ブラウザごとに絞って判定に渡す)
    g2Variants: G2Variant[];
    examples: Map<string, Example>;
    browsers: Browsers;
    osWheel: () => string;
    parking: { x: number; y: number };
    lodCache: Map<string, LodShot>;
    log: (line: string) => void;
}

type Handler = (ctx: RunContext, example: Example, dir: string) => Promise<Omit<ExampleResult, 'id' | 'startedAt' | 'durationMs' | 'runAt' | 'env'> & { env?: ExampleResult['env'] }>;

const obj = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function transformOf(value: unknown, label: string): Transform {
    const t = obj(value);
    if (typeof t.x !== 'number' || typeof t.y !== 'number' || typeof t.k !== 'number') throw new ExpectationError(`${label} の表示の位置 (x, y, k) を読めません`);
    return { x: t.x, y: t.y, k: t.k };
}

const sameT = (a: Transform, b: Transform): boolean => a.x === b.x && a.y === b.y && a.k === b.k;

const r2 = (v: number): number => Math.round(v * 100) / 100;

const STEP_OPS = new Set(['setTransform', 'pan', 'zoom', 'fold', 'popover', 'wait', 'hover', 'replaceDocument', 'focusNode', 'panBy']);

function stepsOf(value: unknown, label: string): Step[] {
    if (!Array.isArray(value) || value.length === 0) throw new ExpectationError(`${label} の手順 (steps) がありません`);
    for (const step of value) if (!STEP_OPS.has(String(obj(step).op))) throw new ExpectationError(`${label} の手順に知らない操作があります: ${JSON.stringify(step)}`);
    return value as Step[];
}

const scaleOfName = (name: string): string => /-(fit|0\.15|0\.3|0\.87|1\.5|1|8)(?:-|$)/.exec(name)?.[1] ?? '1';

// 承認した絵を撮ったときの待ちと同じかを、expect.yaml の capture の文で確かめる
function checkCaptureText(example: Example, value: unknown): void {
    if (value === undefined) return;
    if (typeof value !== 'string' || !/5 フレームと 1\.5 秒で t0/.test(value) || !/5 秒と 2 フレームで t5/.test(value)) throw new ExpectationError(`${example.id} の撮り方 (${String(value)}) が道具の待ちと違います`);
}

// ---- 場面の条件のファイル (records の conditions.json の scenes と appScenes) ----

interface MatrixScene {
    id: string;
    app?: string;
    scale: string;
    theme: 'light' | 'dark';
    interaction?: 'view' | 'edit';
    steps: Step[];
    waitAnimations?: boolean;
    expected?: Transform;
    expectedFolded?: number[];
    expectedPopover?: number | null;
}

function readScenes(file: string): { scenes: MatrixScene[]; appScenes: MatrixScene[] } {
    const value = JSON.parse(readFileSync(requireFile(file, '場面の条件のファイル'), 'utf8')) as { scenes?: MatrixScene[]; appScenes?: MatrixScene[] };
    return { scenes: value.scenes ?? [], appScenes: value.appScenes ?? [] };
}

const APPS: AppName[] = ['dags-viewer', 'projects-dag', 'zu'];

function comboOf(scene: MatrixScene): Combo {
    const app = scene.app === undefined ? null : APPS.find((a) => a === scene.app);
    if (app === undefined) throw new ExpectationError(`組 ${scene.id} の使う側のアプリ ${scene.app} を知りません`);
    return {
        id: scene.id,
        app,
        theme: scene.theme,
        interaction: scene.interaction ?? 'view',
        scale: scene.scale,
        steps: stepsOf(scene.steps, scene.id),
        waitAnimations: scene.waitAnimations ?? false,
        expected: scene.expected,
        expectedFolded: scene.expectedFolded,
        expectedPopover: scene.expectedPopover,
    };
}

// 代表の場面の組 (例の conditions の steps と expectedTransform)
function comboFromExpect(example: Example): Combo {
    const c = section(example, 'conditions');
    if (c.appCss !== undefined && c.appCss !== 'なし') throw new ExpectationError(`${example.id} の appCss (${String(c.appCss)}) を扱いません`);
    return {
        id: example.name,
        app: null,
        theme: c.theme === 'dark' ? 'dark' : 'light',
        interaction: 'view',
        scale: scaleOfName(example.name),
        steps: stepsOf(c.steps, example.id),
        waitAnimations: false,
        expected: c.expectedTransform === undefined ? undefined : transformOf(c.expectedTransform, example.id),
    };
}

const REPRESENTATIVE = ['static-fit-light', 'static-1-light', 'near-pan-fit-light', 'near-pan-1-light', 'far-pan-fit-light', 'far-pan-1-light', 'zoom-pan-fit-light', 'zoom-pan-1-light', 'fold-fit-light', 'fold-1-light', 'popover-fit-light', 'popover-1-light'];
const EDIT_CHECK = ['static-fit-light-edit', 'static-1-light-edit', 'zoom-pan-fit-light-edit', 'zoom-pan-1-light-edit', 'zoom-pan-fit-dark-edit', 'zoom-pan-fit-dark'];

function editCheckCombo(example: Example): Combo {
    const c = section(example, 'conditions');
    const file = fromRepo(String(c.conditionsFile ?? ''));
    const scene = readScenes(file).scenes.find((s) => s.id === example.name);
    if (!scene) throw new ExpectationError(`${rel(file)} に組 ${example.name} がありません`);
    const combo = comboOf(scene);
    const interaction = String(c.interaction ?? 'view').startsWith('edit') ? 'edit' : 'view';
    if (combo.interaction !== interaction || combo.theme !== c.theme) throw new ExpectationError(`${example.id} の interaction か theme が条件のファイルと合いません`);
    return combo;
}

function representativeCombos(ctx: RunContext): Combo[] {
    return REPRESENTATIVE.map((name) => {
        const example = ctx.examples.get(`visual/${name}`);
        if (!example) throw new ExpectationError(`代表の場面の例 visual/${name} がありません`);
        return comboFromExpect(example);
    });
}

// Chrome と Firefox では far-pan-fit-light の 1、2、4 回目のパンの押す点がノードの詳細の文字に当たり、図が動かない (Safari と WKWebView では何もない所)。
// 承認したときと同じく、押す点だけを変えた補いの場面に置き換える。手順のあとの表示位置の期待は元の場面と同じ
const FAR_PAN_ALT = { replaces: 'far-pan-fit-light', id: 'far-pan-fit-light-alt', file: rel(join(RECORDS, 'visual-other/conditions-far-pan-alt.json')) };

function withFarPanAlt(combos: Combo[]): Combo[] {
    const file = fromRepo(FAR_PAN_ALT.file);
    const scene = readScenes(file).scenes.find((s) => s.id === FAR_PAN_ALT.id);
    if (!scene) throw new ExpectationError(`${rel(file)} に組 ${FAR_PAN_ALT.id} がありません`);
    const alt = comboOf(scene);
    const original = combos.find((c) => c.id === FAR_PAN_ALT.replaces);
    if (!original) throw new ExpectationError(`代表の場面に ${FAR_PAN_ALT.replaces} がありません`);
    if (!sameTransform(alt.expected ?? null, original.expected)) throw new ExpectationError(`${FAR_PAN_ALT.id} の手順のあとの表示位置の期待が ${FAR_PAN_ALT.replaces} と違います`);
    return combos.map((c) => (c.id === FAR_PAN_ALT.replaces ? alt : c));
}

// ---- 見た目の判定をまとめる ----

function visualSummary(rows: VisualRow[]): { summary: string; numbers: Record<string, unknown>; images: string[]; crops: string[] } {
    const count = (v: VisualRow['verdictA']): number => rows.filter((r) => r.verdictA === v).length;
    const g2 = rows.filter((r) => r.g2 !== null);
    const g2Max = Math.max(0, ...g2.map((r) => r.b?.diffPixels ?? 0));
    const a = rows.filter((r) => r.a);
    const spreads = rows.map((r) => r.transformSpread);
    const spreadMax = spreads.some((v) => v === null) ? null : Math.max(0, ...(spreads as number[]));
    const summary = `${rows.length} 行: 合格 ${count('合格')}、許した差と同じ ${count('許した差と同じ')}、判断待ち ${count('判断待ち')}。改善と 0.13.0 の差 (最大の行) ${Math.max(0, ...a.map((r) => r.a!.diffPixels))} 画素、32 を超える差 ${Math.max(0, ...a.map((r) => r.a!.strongPixels))}、最大の差 ${Math.max(0, ...a.map((r) => r.a!.maxDiff))}。G2 ${g2.length > 0 ? `${g2.filter((r) => r.g2 && r.b?.diffPixels === 0).length}/${g2.length} 行で差 0${g2.some((r) => r.g2 && r.b?.diffPixels !== 0) ? `、${g2.filter((r) => r.g2 && r.b?.diffPixels !== 0).length} 行は 0.13.0 の揺れの記録と同じ` : ''} (最大 ${g2Max} 画素)` : 'なし'}。描き方の間の表示位置の差の最大 ${spreadMax === null ? '読めない行あり' : spreadMax}`;
    return {
        summary,
        numbers: {
            rows: rows.length,
            pass: count('合格'),
            sameAsAccepted: count('許した差と同じ'),
            pending: count('判断待ち'),
            g2Rows: g2.length,
            g2Zero: g2.filter((r) => r.g2 && r.b?.diffPixels === 0).length,
            g2SameAsRecordedBaseline: g2.filter((r) => r.g2 && r.b?.diffPixels !== 0).length,
            g2MaxDiffPixels: g2Max,
            stateMismatch: rows.filter((r) => !r.stateMatch).length,
            transformSpreadMax: spreadMax,
            transformSpreadByRow: rows.map((r) => ({ combo: r.combo, time: r.time, spread: r.transformSpread })),
        },
        images: rows.slice(0, 2).flatMap((r) => Object.values(r.images)),
        crops: rows.flatMap((r) => [...(r.verdictA === '判断待ち' ? (r.a?.crops ?? []) : []), ...(r.g2 === false ? (r.b?.crops ?? []) : [])]),
    };
}

async function captureAll(scene: SceneContext, combos: Combo[], renderers: Renderer[]): Promise<Array<Partial<Record<Renderer, ComboRun>>>> {
    const out: Array<Partial<Record<Renderer, ComboRun>>> = [];
    for (const combo of combos) {
        const set: Partial<Record<Renderer, ComboRun>> = {};
        for (const renderer of renderers) set[renderer] = await captureCombo(scene, combo, renderer);
        out.push(set);
    }
    return out;
}

const invalidCount = (runs: Array<{ attempts: Array<{ valid: boolean }> }>): number => runs.reduce((sum, r) => sum + r.attempts.filter((a) => !a.valid).length, 0);

async function envOf(scene: SceneContext): Promise<EnvironmentRecord> {
    return recordEnvironment(scene.windowId);
}

// 場面の組を 3 つの描き方で撮り、改善と 0.13.0 (U4 の線か許した画像)、切った描き方と 0.13.0 (G2) で判定する
async function visualCombosResult(ctx: RunContext, scene: SceneContext, dir: string, combos: Combo[], options: { allowAccepted: boolean; allowed?: string[]; g2: boolean; notes?: string[] }) {
    const before = await envOf(scene);
    const sets = await captureAll(scene, combos, RENDERERS);
    const rows = sets.flatMap((set) => judgeCombo(set, { diffDir: join(dir, 'diff'), accepted: ctx.accepted, allowAccepted: options.allowAccepted, allowed: options.allowed, g2: options.g2, g2Variants: ctx.g2Variants.filter((v) => v.browser === 'Safari') }));
    const after = await envOf(scene);
    const { verdict, reasons } = verdictOfRows(rows);
    const s = visualSummary(rows);
    return { verdict, reasons, ...s, detail: { rows }, env: { before, after }, invalidAttempts: invalidCount(sets.flatMap((set) => Object.values(set))), notes: options.notes ?? [], references: [...spreadReferences(rows), ...g2References(rows)] };
}

// 描き方の間の表示位置の差が 0 でない行 (同じとみなす上限は 1e-9)
function spreadReferences(rows: VisualRow[]): string[] {
    return rows
        .filter((r) => r.transformSpread !== 0)
        .map((r) => `表示位置の描き方の間の差 ${r.combo} ${r.time}: ${r.transformSpread ?? '読めない'} (1e-9 以下は同じとみなす)`);
}

function g2References(rows: VisualRow[]): string[] {
    return rows.filter((r) => r.g2 === true && r.g2Note).map((r) => `G2 ${r.combo} ${r.time}: 差 ${r.b?.diffPixels} 画素 (最大 ${r.b?.maxDiff}) だが ${r.g2Note}`);
}

// ---- 速さ ----

interface BaselineSpeedItem {
    id: string;
    kind: 'pan' | 'zoom' | 'drag';
    start: Transform;
    frameEstimateMs: number;
    pan?: PanSpec;
    drag?: DragPlan;
}

function baselineSpeedItem(id: string): BaselineSpeedItem {
    const value = JSON.parse(readFileSync(INPUTS.baselineConditions.path, 'utf8')) as { speed: { items: BaselineSpeedItem[] } };
    const item = value.speed.items.find((i) => i.id === id);
    if (!item) throw new ExpectationError(`records/baseline/conditions.json の speed に ${id} がありません`);
    return item;
}

function speedLine(label: string, runs: SpeedRun[]): string {
    return `${label}: ${runs.map((r) => `${r.stats.fps}fps (p95 ${r.stats.p95Ms}ms、最長 ${r.stats.maxMs}ms)`).join(' / ')}`;
}

function checkFps(reasons: string[], label: string, values: number[], rule: { min: number; everyRun: boolean }): void {
    const failed = rule.everyRun ? values.filter((v) => v < rule.min) : values.every((v) => v < rule.min) ? values : [];
    if (failed.length > 0) reasons.push(`${label}: ${values.join(' / ')}fps (線は ${rule.min} 以上${rule.everyRun ? '、2 回とも' : ''})`);
}

const REPEAT = 2;

const pan: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', 'p95', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    const p95Max = atMostMs(example, 'p95', expect.p95);
    const c = section(example, 'conditions');
    const item = baselineSpeedItem(example.name);
    if (item.kind !== 'pan' || !item.pan || !sameT(item.start, transformOf(c.start, example.id))) throw new ExpectationError(`${example.id} の始めの位置が records/baseline/conditions.json の ${item.id} と違います`);
    if (!/60 フレーム/.test(String(c.operation)) || !/\(200, 120\)/.test(String(c.operation))) throw new ExpectationError(`${example.id} の操作が道具のパンと違います`);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const runs: SpeedRun[] = [];
    for (let run = 1; run <= REPEAT; run += 1) {
        runs.push(await measurePan({ windowId: scene.windowId, page: ctx.pages.improved, start: item.start, frameEstimateMs: item.frameEstimateMs, parking: ctx.parking }, item.pan, run, join(dir, `run-${run}.invalid.json`)));
    }
    const after = await envOf(scene);
    const reasons: string[] = [];
    checkFps(reasons, 'fps', runs.map((r) => r.stats.fps), fpsRule);
    for (const r of runs) if (r.stats.p95Ms > p95Max) reasons.push(`${r.run} 回目の p95 ${r.stats.p95Ms}ms (線は ${p95Max}ms 以下)`);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: speedLine('パン', runs),
        numbers: { runs: runs.map((r) => ({ fps: r.stats.fps, medianMs: r.stats.medianMs, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, frames: r.stats.frames, effect: r.effect })) },
        images: [],
        crops: [],
        detail: { runs },
        env: { before, after },
        invalidAttempts: invalidCount(runs),
        notes: [],
    };
};

const dragFit: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', '押した直後の最長フレーム', '離した直後の最長フレーム', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    const pressMax = atMostMs(example, '押した直後の最長フレーム', expect['押した直後の最長フレーム']);
    const releaseMax = atMostMs(example, '離した直後の最長フレーム', expect['離した直後の最長フレーム']);
    const c = section(example, 'conditions');
    const item = baselineSpeedItem('drag-fit');
    if (item.kind !== 'drag' || !item.drag || !sameT(item.start, transformOf(c.start, example.id))) throw new ExpectationError(`${example.id} の始めの位置が records/baseline/conditions.json の drag-fit と違います`);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    const all: Record<string, SpeedRun[]> = {};
    // 計測した頁: 改善した描き方と、zu のカーソルの扱いを写した頁 (承認したときの measured の「zu の上書き」)
    for (const [label, page] of [['改善した描き方', ctx.pages.improved], ['zu のカーソルの扱い', ctx.pages.zuCursor]] as const) {
        const runs: SpeedRun[] = [];
        for (let run = 1; run <= REPEAT; run += 1) {
            runs.push(await measureDrag({ windowId: scene.windowId, page, start: item.start, frameEstimateMs: item.frameEstimateMs, parking: ctx.parking }, item.drag, run, join(dir, `${label}-${run}.invalid.json`), join(dir, 'raw', 'drag-map.png')));
        }
        all[label] = runs;
        checkFps(reasons, `${label} の fps`, runs.map((r) => r.stats.fps), fpsRule);
        for (const r of runs) {
            const pr = pressRelease(r.stats);
            if (pr.press === null || pr.press > pressMax) reasons.push(`${label} ${r.run} 回目の押した直後の最長フレーム ${pr.press}ms (線は ${pressMax}ms 以下)`);
            if (pr.release === null || pr.release > releaseMax) reasons.push(`${label} ${r.run} 回目の離した直後の最長フレーム ${pr.release}ms (線は ${releaseMax}ms 以下)`);
        }
    }
    const after = await envOf(scene);
    const line = Object.entries(all)
        .map(([label, runs]) => `${label}: ${runs.map((r) => `${r.stats.fps}fps、押した直後 ${pressRelease(r.stats).press}ms / 離した直後 ${pressRelease(r.stats).release}ms`).join('、')}`)
        .join('。');
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: line,
        numbers: Object.fromEntries(Object.entries(all).map(([label, runs]) => [label, runs.map((r) => ({ fps: r.stats.fps, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, ...pressRelease(r.stats), effect: r.effect }))])),
        images: [],
        crops: [],
        detail: all,
        env: { before, after },
        invalidAttempts: invalidCount(Object.values(all).flat()),
        notes: [],
    };
};

// records/lod-fix/plan.json と records/lod/plan.json の速さの組の操作 (頁の中の合成のホイール。30 フレーム、deltaY 8、20 フレームごとに寄せと引きを替える)
const ZOOM: ZoomSpec = { x: 800, y: 448, deltaY: -8, frames: 30, turnEvery: 20 };
const ZOOM_FRAME_MS = 50;

function checkZoomOperation(example: Example, operation: unknown): void {
    const s = String(operation ?? '');
    if (!/30 フレーム/.test(s) || !/deltaY 8/.test(s) || !/20 フレームごと/.test(s)) throw new ExpectationError(`${example.id} の操作 (${s}) が道具のズームと違います`);
}

async function zoomRuns(ctx: RunContext, scene: SceneContext, dir: string, label: string, page: Omit<LodPage, 'windowId' | 'frameEstimateMs'>, check: { minScaleRatio?: number; maxScaleRatio?: number }) {
    const runs = [];
    for (let run = 1; run <= REPEAT; run += 1) runs.push(await measureZoom({ ...page, windowId: scene.windowId, frameEstimateMs: ZOOM_FRAME_MS }, ZOOM, check, run, join(dir, `${label}-${run}.invalid.json`)));
    return runs;
}

const zoomLod: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', 'LoD', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    if (!/30 回のホイールの全部で付く/.test(String(expect.LoD))) throw new ExpectationError(`${example.id} の LoD の期待を読めません: ${String(expect.LoD)}`);
    const c = section(example, 'conditions');
    checkZoomOperation(example, c.operation);
    const interaction = c.interaction === 'edit' ? 'edit' : 'view';
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const runs = await zoomRuns(ctx, scene, dir, example.name, { page: ctx.pages.improved, theme: 'light', interaction, start: transformOf(c.start, example.id) }, { minScaleRatio: 1.05 });
    const after = await envOf(scene);
    const reasons: string[] = [];
    checkFps(reasons, 'fps', runs.map((r) => r.stats.fps), fpsRule);
    for (const r of runs) if (r.lodDuringZoom.wheels !== ZOOM.frames || r.lodDuringZoom.withLod !== ZOOM.frames) reasons.push(`${r.run} 回目の LoD を使ったホイール ${r.lodDuringZoom.withLod}/${r.lodDuringZoom.wheels} (期待 30/30)`);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: `${runs.map((r) => `${r.stats.fps}fps (p95 ${r.stats.p95Ms}ms、最長 ${r.stats.maxMs}ms、LoD ${r.lodDuringZoom.withLod}/${r.lodDuringZoom.wheels})`).join(' / ')}`,
        numbers: { runs: runs.map((r) => ({ fps: r.stats.fps, medianMs: r.stats.medianMs, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, lod: r.lodDuringZoom, ratio: r2(r.ratio * 10000) / 10000, gpu: r.gpu })) },
        images: [],
        crops: [],
        detail: { runs },
        env: { before, after },
        invalidAttempts: invalidCount(runs),
        notes: [],
    };
};

const zoom03In: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    const c = section(example, 'conditions');
    const start = transformOf(c.start, example.id);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const runs = await zoomRuns(ctx, scene, dir, example.name, { page: ctx.pages.improved, theme: 'light', interaction: 'view', start }, { minScaleRatio: 1.05 });
    const after = await envOf(scene);
    const reasons: string[] = [];
    checkFps(reasons, 'fps', runs.map((r) => r.stats.fps), { ...fpsRule, everyRun: true });
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: `${runs.map((r) => `${r.stats.fps}fps (p95 ${r.stats.p95Ms}ms、最長 ${r.stats.maxMs}ms、LoD ${r.lodDuringZoom.withLod}/${r.lodDuringZoom.wheels})`).join(' / ')}`,
        numbers: { runs: runs.map((r) => ({ fps: r.stats.fps, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, lod: r.lodDuringZoom, kEnd: r.transformAfter.k })) },
        images: [],
        crops: [],
        detail: { runs },
        env: { before, after },
        invalidAttempts: invalidCount(runs),
        notes: ['2 回とも線を超えることを見る (承認したときの測り方が 2 回で、期待の文に回の数が書かれていないため)'],
    };
};

const zoomNoLod: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', 'LoD', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    if (!/付かない/.test(String(expect.LoD))) throw new ExpectationError(`${example.id} の LoD の期待を読めません: ${String(expect.LoD)}`);
    checkZoomOperation(example, section(example, 'conditions').operation);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    const all: Record<string, Awaited<ReturnType<typeof zoomRuns>>> = {};
    // records/lod/plan.json の zoom-0.5 と zoom-1 の位置 (LoD を使わない倍率)
    for (const [label, start] of [['0.5 倍', { x: -130, y: -600, k: 0.5 }], ['1 倍', { x: -260, y: -1200, k: 1 }]] as const) {
        const runs = await zoomRuns(ctx, scene, dir, label, { page: ctx.pages.improved, theme: 'light', interaction: 'view', start }, { minScaleRatio: 1.05 });
        all[label] = runs;
        checkFps(reasons, `${label} の fps`, runs.map((r) => r.stats.fps), fpsRule);
        for (const r of runs) if (r.toggles > 0 || r.lodDuringZoom.withLod > 0) reasons.push(`${label} ${r.run} 回目で LoD が付いた (付け外し ${r.toggles}、LoD を使ったホイール ${r.lodDuringZoom.withLod})`);
    }
    const after = await envOf(scene);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: Object.entries(all).map(([label, runs]) => `${label}: ${runs.map((r) => `${r.stats.fps}fps (付け外し ${r.toggles})`).join(' / ')}`).join('。'),
        numbers: Object.fromEntries(Object.entries(all).map(([label, runs]) => [label, runs.map((r) => ({ fps: r.stats.fps, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, toggles: r.toggles, lod: r.lodDuringZoom }))])),
        images: [],
        crops: [],
        detail: all,
        env: { before, after },
        invalidAttempts: invalidCount(Object.values(all).flat()),
        notes: [],
    };
};

// records/lod/plan.json の osSpeed の操作 (1 回 8 px を 16ms ごとに寄せ 20 回、60ms おいて引き 10 回)
const OS_GESTURES: OsGesture[] = [
    { dy: 8, count: 20, intervalMs: 16, pauseMs: 60 },
    { dy: -8, count: 10, intervalMs: 16 },
];

const zoomOsWheel: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    const all: Record<string, Awaited<ReturnType<typeof measureOsZoom>>[]> = {};
    for (const [label, start] of [['全体の倍率', { x: 48.000000000000114, y: 556.16270023467, k: 0.07672686460565248 }], ['0.15 倍', { x: 20, y: 540, k: 0.15 }]] as const) {
        const runs = [];
        for (let run = 1; run <= REPEAT; run += 1) {
            runs.push(
                await measureOsZoom(
                    { windowId: scene.windowId, page: ctx.pages.improved, theme: 'light', interaction: 'view', start, frameEstimateMs: ZOOM_FRAME_MS },
                    { osWheel: ctx.osWheel(), map: scene.map, parking: ctx.parking, point: { x: 800, y: 448 }, gestures: OS_GESTURES, minScaleRatio: 1.02 },
                    run,
                    join(dir, `${label}-${run}.invalid.json`),
                ),
            );
        }
        all[label] = runs;
        checkFps(reasons, `${label} の fps`, runs.map((r) => r.stats.fps), fpsRule);
    }
    const after = await envOf(scene);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: Object.entries(all).map(([label, runs]) => `${label}: ${runs.map((r) => `${r.stats.fps}fps (p95 ${r.stats.p95Ms}ms、最長 ${r.stats.maxMs}ms、本物のホイール ${r.trustedWheels})`).join(' / ')}`).join('。'),
        numbers: Object.fromEntries(Object.entries(all).map(([label, runs]) => [label, runs.map((r) => ({ fps: r.stats.fps, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, frames: r.stats.frames, trustedWheels: r.trustedWheels, ratio: r.ratio }))])),
        images: [],
        crops: [],
        detail: all,
        env: { before, after },
        invalidAttempts: invalidCount(Object.values(all).flat()),
        notes: [],
    };
};

// ---- LoD の絵 ----

const STARTS: Record<string, Transform> = {
    fit: { x: 48.000000000000114, y: 556.16270023467, k: 0.07672686460565248 },
    '0.15': { x: 20, y: 540, k: 0.15 },
    '0.3': { x: 20, y: 195, k: 0.3 },
    '1': { x: -260, y: -1200, k: 1 },
};

interface LodItem {
    name: string;
    page: string;
    theme: 'light' | 'dark';
    interaction: 'view' | 'edit';
    scale: string;
    zoom: boolean;
}

async function lodShotCached(ctx: RunContext, scene: SceneContext, item: LodItem): Promise<LodShot> {
    const key = JSON.stringify({ page: item.page, theme: item.theme, interaction: item.interaction, scale: item.scale, zoom: item.zoom });
    const cached = ctx.lodCache.get(key);
    if (cached) return cached;
    const start = STARTS[item.scale];
    if (!start) throw new ExpectationError(`倍率 ${item.scale} の位置がありません`);
    const shot = await lodShot({ windowId: scene.windowId, page: item.page, theme: item.theme, interaction: item.interaction, start, frameEstimateMs: ZOOM_FRAME_MS }, { dir: join(ctx.out, 'shots', 'lod'), name: item.name, zoom: item.zoom, after: true });
    ctx.lodCache.set(key, shot);
    ctx.log(`  LoD ${item.name}: ${shot.zoom ? `ズームの間 data-lod ${shot.zoom.lodBefore}/${shot.zoom.lodAfter}、止まって戻す 1 コマ ${shot.settleRedraw.maxIntervalMs}ms、` : ''}止まったあと ${shot.after?.sha256.slice(0, 10)}`);
    return shot;
}

// 承認した LoD の絵の名前 (records の stills/shots の名前) から、頁と倍率とテーマを決める
function lodItemOfApproved(ctx: RunContext, file: string): LodItem {
    const name = file.split('/').at(-1) ?? '';
    const m = /^(new-(view|edit)|lod|app-(dags-viewer|projects-dag|zu))-(fit|0\.15|0\.3)-(light|dark)-zoom\.png$/.exec(name);
    if (!m) throw new ExpectationError(`承認した絵の名前 ${name} から条件を決められません`);
    const app = m[3] as AppName | undefined;
    const scale = m[4]!;
    const theme = m[5] as 'light' | 'dark';
    const interaction = m[2] === 'edit' ? 'edit' : 'view';
    return { name: `${interaction}-${app ?? 'plain'}-${scale}-${theme}`, page: app ? ctx.pages.apps[app].improved : ctx.pages.improved, theme, interaction, scale, zoom: true };
}

const lodSettleFrame: Handler = async (ctx, example) => {
    const expect = expectKeys(example, ['全体の倍率', '0.15 倍', '0.3 倍']);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    const values: Record<string, number | null> = {};
    for (const [label, scale] of [['全体の倍率', 'fit'], ['0.15 倍', '0.15'], ['0.3 倍', '0.3']] as const) {
        const max = atMostMs(example, label, expect[label]);
        const shot = await lodShotCached(ctx, scene, { name: `view-plain-${scale}-light`, page: ctx.pages.improved, theme: 'light', interaction: 'view', scale, zoom: true });
        const value = shot.settleRedraw.maxIntervalMs;
        values[label] = value;
        if (value === null) reasons.push(`${label}: 止まって外れた記録がない (ズームの間に LoD が付かなかったか、外れなかった)`);
        else if (value > max) reasons.push(`${label}: 止まって文字に戻す 1 コマ ${value}ms (線は ${max}ms 以下)`);
    }
    const after = await envOf(scene);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: Object.entries(values).map(([label, v]) => `${label} ${v}ms`).join('、'),
        numbers: values,
        images: [],
        crops: [],
        detail: values,
        env: { before, after },
        invalidAttempts: 0,
        notes: ['1 回ずつ測る (承認したときの記録 records/lod.md と同じ)'],
    };
};

const lodZoom: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['絵']);
    if (!/U4 の線で比べる/.test(String(expect['絵']))) throw new ExpectationError(`${example.id} の絵の期待を読めません`);
    const approve = stringList(example.spec.approve);
    const measured = (obj(example.spec.measured).images as Array<{ image: string; sha256: string }> | undefined) ?? [];
    if (approve.length !== 13) throw new ExpectationError(`${example.id} の承認した絵が ${approve.length} 枚です (13 枚のはず)`);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    const rows: Array<{ approved: string; image: string; lod: boolean; numbers: PairNumbers }> = [];
    for (const file of approve) {
        const approved = requireFile(fromRepo(file), '承認した LoD の絵');
        const sha = measured.find((m) => m.image === file)?.sha256;
        const actualSha = fileSha256(readFileSync(approved));
        if (!isSha256(sha) || sha !== actualSha) throw new ExpectationError(`承認した絵 ${file} の sha256 が expect.yaml と違います`);
        const item = lodItemOfApproved(ctx, file);
        const shot = await lodShotCached(ctx, scene, item);
        if (!shot.zoom) throw new Error(`${item.name} のズームの間の絵がありません`);
        const c = compareFiles(approved, shot.zoom.image, { diffImage: join(dir, 'diff', `${item.name}-diff.png`), cropPrefix: join(dir, 'crops', item.name), labels: ['approved', 'now'] });
        const lod = shot.zoom.lodBefore && shot.zoom.lodAfter && shot.zoom.togglesDuring === 0;
        rows.push({ approved: file, image: rel(shot.zoom.image), lod, numbers: numbersOf(c) });
        if (!c.u4) reasons.push(`${item.name}: 承認した絵と U4 の線を超える差 (${c.diffPixels} / ${c.strongPixels} / ${c.maxDiff})`);
    }
    const after = await envOf(scene);
    const pending = reasons.length > 0;
    return {
        verdict: pending ? '判断待ち' : '通過',
        reasons,
        summary: `${rows.length} 枚: 承認した絵と U4 の線で合格 ${rows.filter((r) => r.numbers.u4).length}。差 0 画素 ${rows.filter((r) => r.numbers.diffPixels === 0).length}。差の最大 ${Math.max(0, ...rows.map((r) => r.numbers.diffPixels))} 画素 (32 を超える差 ${Math.max(0, ...rows.map((r) => r.numbers.strongPixels))}、最大の差 ${Math.max(0, ...rows.map((r) => r.numbers.maxDiff))})。撮る間 LoD が付いたまま ${rows.filter((r) => r.lod).length}/${rows.length}`,
        numbers: { rows: rows.length, u4: rows.filter((r) => r.numbers.u4).length, zero: rows.filter((r) => r.numbers.diffPixels === 0).length, lodOn: rows.filter((r) => r.lod).length },
        images: rows.map((r) => r.image),
        crops: rows.flatMap((r) => (r.numbers.u4 ? [] : r.numbers.crops)),
        detail: { rows },
        env: { before, after },
        invalidAttempts: 0,
        notes: [],
    };
};

const lodAfter: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['G2', '直す前']);
    g2Rule(example, expect.G2);
    if (!/直す前の改善と差 0/.test(String(expect['直す前']))) throw new ExpectationError(`${example.id} の直す前の期待を読めません`);
    const scene = await ctx.browsers.safari();
    const before = await envOf(scene);
    const reasons: string[] = [];
    // G2: 止まったあとの絵 (lod.ts shots の after)。閲覧と GUI 編集 x 全体 / 0.15 / 0.3 / 1 の明るいと全体の暗い
    const g2Rows: Array<{ name: string; g2: PairNumbers; improvedVs013: PairNumbers }> = [];
    const combos: Array<[ 'view' | 'edit', string, 'light' | 'dark']> = [];
    for (const interaction of ['view', 'edit'] as const) {
        for (const scale of ['fit', '0.15', '0.3', '1']) combos.push([interaction, scale, 'light']);
        combos.push([interaction, 'fit', 'dark']);
    }
    for (const [interaction, scale, theme] of combos) {
        const name = `${interaction}-${scale}-${theme}`;
        const improved = await lodShotCached(ctx, scene, { name: `${interaction}-plain-${scale}-${theme}`, page: ctx.pages.improved, theme, interaction, scale, zoom: true });
        const nc = await lodShotCached(ctx, scene, { name: `nc-${name}`, page: ctx.pages.noComposite, theme, interaction, scale, zoom: false });
        const base = await lodShotCached(ctx, scene, { name: `base-${name}`, page: ctx.pages.baseline, theme, interaction, scale, zoom: false });
        const g2 = compareFiles(base.after!.image, nc.after!.image, { diffImage: join(dir, 'diff', `${name}-g2-diff.png`), cropPrefix: join(dir, 'crops-g2', name), labels: ['0.13.0', 'no-composite'] });
        const u4 = compareFiles(base.after!.image, improved.after!.image, { diffImage: join(dir, 'diff', `${name}-improved-diff.png`) });
        g2Rows.push({ name, g2: numbersOf(g2), improvedVs013: numbersOf(u4) });
        if (g2.diffPixels !== 0) reasons.push(`G2 ${name}: 切った描き方と 0.13.0 に ${g2.diffPixels} 画素の差`);
    }
    // 直す前: 位置がそろう手順 (代表の 12 場面と GUI 編集と暗いテーマの 6 場面) の改善した描き方を、直す前の改善の絵と比べる
    const old: Array<{ combo: Combo; dir: string }> = [
        ...representativeCombos(ctx).map((combo) => ({ combo, dir: join(RECORDS, 'lod-build/shots/improved') })),
        ...EDIT_CHECK.map((name) => {
            const e = ctx.examples.get(`visual/${name}`);
            if (!e) throw new ExpectationError(`例 visual/${name} がありません`);
            return { combo: editCheckCombo(e), dir: join(RECORDS, 'lod-fix/edit-check/old/improved') };
        }),
    ];
    const oldRows: Array<{ combo: string; time: string; numbers: PairNumbers }> = [];
    for (const { combo, dir: oldDir } of old) {
        const run = await captureCombo(scene, combo, 'improved');
        for (const time of ['t0', 't5'] as const) {
            const file = requireFile(join(oldDir, `${combo.id}-${time}.png`), '直す前の改善の絵');
            const c = compareFiles(file, run.shots[time].image, { diffImage: join(dir, 'diff', `old-${combo.id}-${time}-diff.png`), cropPrefix: join(dir, 'crops-old', `${combo.id}-${time}`), labels: ['old', 'now'] });
            oldRows.push({ combo: combo.id, time, numbers: numbersOf(c) });
            if (c.diffPixels !== 0) reasons.push(`直す前 ${combo.id} ${time}: 直す前の改善と ${c.diffPixels} 画素の差 (32 を超える差 ${c.strongPixels}、最大 ${c.maxDiff})`);
        }
    }
    const after = await envOf(scene);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: `G2 ${g2Rows.filter((r) => r.g2.diffPixels === 0).length}/${g2Rows.length} で差 0 (最大 ${Math.max(0, ...g2Rows.map((r) => r.g2.diffPixels))} 画素)。直す前の改善と ${oldRows.filter((r) => r.numbers.diffPixels === 0).length}/${oldRows.length} で差 0 (最大 ${Math.max(0, ...oldRows.map((r) => r.numbers.diffPixels))} 画素)`,
        numbers: { g2Rows: g2Rows.length, g2Zero: g2Rows.filter((r) => r.g2.diffPixels === 0).length, oldRows: oldRows.length, oldZero: oldRows.filter((r) => r.numbers.diffPixels === 0).length },
        images: [],
        crops: [...g2Rows.flatMap((r) => r.g2.crops), ...oldRows.flatMap((r) => r.numbers.crops)],
        detail: { g2Rows, oldRows },
        env: { before, after },
        invalidAttempts: 0,
        notes: ['止まったあとの改善と 0.13.0 の U4 の数値は detail の improvedVs013 に残す (expect の判定は G2 と直す前の 2 つ)'],
    };
};

// ---- 見た目の場面 ----

const representative: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['U4 の線', 'G2', 'acceptedSha256']);
    const { allowAccepted } = u4Rule(example, expect['U4 の線']);
    g2Rule(example, expect.G2);
    checkCaptureText(example, section(example, 'conditions').capture);
    const sha = expect.acceptedSha256;
    const allowed = isSha256(sha) ? [sha] : [];
    const scene = await ctx.browsers.safari();
    return visualCombosResult(ctx, scene, dir, [comboFromExpect(example)], {
        allowAccepted: allowAccepted && allowed.length > 0,
        allowed,
        g2: true,
        notes: allowed.length > 0 ? [`許した画像は expect の acceptedSha256 (${allowed[0]!.slice(0, 12)}…) だけ`] : ['expect に許した画像がないので U4 の線だけで決める'],
    });
};

const editCheck: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['U4 の線', 'G2']);
    const { allowAccepted } = u4Rule(example, expect['U4 の線']);
    g2Rule(example, expect.G2);
    const scene = await ctx.browsers.safari();
    return visualCombosResult(ctx, scene, dir, [editCheckCombo(example)], { allowAccepted, g2: true });
};

const static8: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['U4 の線', 'G2', 'acceptedSha256']);
    const { allowAccepted } = u4Rule(example, expect['U4 の線']);
    g2Rule(example, expect.G2);
    const sha = expect.acceptedSha256;
    const allowed = isSha256(sha) ? [sha] : [];
    const c = section(example, 'conditions');
    const combo: Combo = { id: example.name, app: null, theme: 'light', interaction: 'view', scale: '8', steps: stepsOf(c.steps, example.id), waitAnimations: false };
    const scene = await ctx.browsers.safari();
    return visualCombosResult(ctx, scene, dir, [combo], {
        allowAccepted: allowAccepted && allowed.length > 0,
        allowed,
        g2: true,
        notes: ['承認したときは測っていない例 (2026-11-09 に初めて撮り、2026-11-10 にユーザーが差を許した)', allowed.length > 0 ? `許した画像は expect の acceptedSha256 (${allowed[0]!.slice(0, 12)}…) だけ` : 'expect に許した画像がないので U4 の線だけで決める'],
    });
};

const dpr1: Handler = async () => {
    const list = screens();
    return {
        verdict: '測れない',
        reasons: [`このマシンの画面は ${list.map((s) => `${s.name} (倍率 ${s.scale})`).join('、')} で、devicePixelRatio 1 の画面がない`],
        summary: '測れない (承認済みの扱い。外の層が整数の px に丸まることは behavior/layer-split-dpr1 で確かめる)',
        numbers: { screens: list },
        images: [],
        crops: [],
        detail: { screens: list },
        invalidAttempts: 0,
        notes: [],
    };
};

function allScenesCombos(): Combo[] {
    const visual2 = readScenes(INPUTS.visual2.path);
    const apps = readScenes(INPUTS.visual2Apps.path);
    const rerun = readScenes(INPUTS.lodRerun.path);
    const rerunById = new Map([...rerun.scenes, ...rerun.appScenes].map((s) => [s.id, s]));
    const list: MatrixScene[] = [...visual2.scenes, ...visual2.appScenes.filter((s) => s.app === 'zu'), ...apps.appScenes];
    // LoD が付いて外れる組は、手順の最後に 1 px 動かして戻す形 (scope.md の U13 の a。records/lod-g2/rerun/conditions.json) で撮る。
    // dags-viewer と projects-dag は印ありの条件 (visual-2-apps) がもう同じ手順を持つ
    return list.map((scene) => {
        const re = rerunById.get(scene.id);
        if (!re || JSON.stringify(re.steps) === JSON.stringify(scene.steps)) return comboOf(scene);
        if (scene.app === 'dags-viewer' || scene.app === 'projects-dag') return comboOf(scene);
        return comboOf({ ...scene, steps: re.steps });
    });
}

const allScenes: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['U4 の線', 'G2']);
    if (!/許した改善後の画像/.test(String(expect['U4 の線']))) throw new ExpectationError(`${example.id} の U4 の線を読めません`);
    g2Rule(example, expect.G2);
    const combos = allScenesCombos();
    if (combos.length !== 102) throw new ExpectationError(`全部の場面の組が ${combos.length} 組です (66 + 36 のはず)`);
    const scene = await ctx.browsers.safari();
    return visualCombosResult(ctx, scene, dir, combos, { allowAccepted: true, g2: true, notes: ['組は records/visual-2 (場面 66、zu 12) と records/visual-2-apps (印あり 24)。LoD が付いて外れる組は records/lod-g2/rerun の手順'] });
};

// ---- ほかのブラウザ ----

const otherBrowsers: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['U4 の線', 'G2']);
    if (!/許した差/.test(String(expect['U4 の線']))) throw new ExpectationError(`${example.id} の U4 の線を読めません`);
    if (!/WKWebView/.test(String(expect.G2))) throw new ExpectationError(`${example.id} の G2 を読めません`);
    const combos = representativeCombos(ctx);
    const reasons: string[] = [];
    const references: string[] = [];
    const sections: Record<string, { verdict: Verdict; reasons: string[]; summary: string; rows: VisualRow[] }> = {};
    let invalid = 0;
    await ctx.browsers.closeSafari();
    try {
        const wk = await ctx.browsers.wkwebview();
        const sets = await captureAll(wk, combos, RENDERERS);
        invalid += invalidCount(sets.flatMap((set) => Object.values(set)));
        const rows = sets.flatMap((set) => judgeCombo(set, { diffDir: join(dir, 'wkwebview', 'diff'), accepted: ctx.accepted, allowAccepted: true, g2: true, g2Variants: ctx.g2Variants.filter((v) => v.browser === 'WKWebView') }));
        const v = verdictOfRows(rows);
        sections.WKWebView = { ...v, summary: visualSummary(rows).summary, rows };
        references.push(...wkReferences(ctx, rows), ...spreadReferences(rows).map((line) => `WKWebView の${line}`), ...g2References(rows).map((line) => `WKWebView の${line}`));
    } finally {
        await ctx.browsers.closeWkWebView();
    }
    const pages = { improved: ctx.pages.improved, noComposite: ctx.pages.noComposite, baseline: ctx.pages.baseline };
    const chromeFirefoxCombos = withFarPanAlt(combos);
    for (const name of ['chromium', 'firefox'] as const) {
        const shot = await shootOtherBrowser(name, chromeFirefoxCombos, pages, join(dir, name), ctx.log);
        const rows = shot.runs.flatMap((set) => judgeCombo(set, { diffDir: join(dir, name, 'diff'), accepted: ctx.accepted, allowAccepted: true, g2: false }));
        const v = verdictOfRows(rows);
        const label = `${name === 'chromium' ? 'Chrome' : 'Firefox'} (${shot.version})`;
        sections[label] = { ...v, summary: visualSummary(rows).summary, rows };
        references.push(...spreadReferences(rows).map((line) => `${label} の${line}`));
    }
    for (const [label, s] of Object.entries(sections)) reasons.push(...s.reasons.map((r) => `${label}: ${r}`));
    const verdicts = Object.values(sections).map((s) => s.verdict);
    const verdict: Verdict = verdicts.includes('失敗') ? '失敗' : verdicts.includes('判断待ち') ? '判断待ち' : '通過';
    const rows = Object.values(sections).flatMap((s) => s.rows);
    const crops = rows.flatMap((r) => [...(r.verdictA === '判断待ち' ? (r.a?.crops ?? []) : []), ...(r.g2 === false ? (r.b?.crops ?? []) : [])]);
    // WKWebView の改善後の絵は Safari の窓の部分 (ツールバーの影、角の丸み) が違い、Safari の許した画像と画素で同じにはならない (records/wkwebview.md)。
    // 判断の助けに、同じ組の Safari の改善後の絵 (この実行で撮ったもの) との差を数値で残す (判定には使わない)
    return {
        verdict,
        reasons,
        summary: Object.entries(sections).map(([label, s]) => `${label}: ${s.summary}`).join(' / '),
        numbers: Object.fromEntries(Object.entries(sections).map(([label, s]) => [label, visualSummary(s.rows).numbers])),
        images: [],
        crops,
        detail: sections,
        invalidAttempts: invalid,
        notes: [
            'Chrome と Firefox の G2 は確かめない (expect の G2 は WKWebView だけ。Chrome は承認したときも全体の倍率で 14〜22 画素の差があった)',
            `Chrome と Firefox では ${FAR_PAN_ALT.replaces} を、押す点を変えた補いの場面 ${FAR_PAN_ALT.id} (${FAR_PAN_ALT.file}) に置き換えて撮る。元の押す点はこの 2 つのブラウザでノードの詳細の文字に当たり、図が動かない (records/visual-other.md。補いの場面の差は 2026-11-09 の触る関門で許した)`,
        ],
        references,
    };
};

// WKWebView の判断待ちの行ごとに、改善後の絵を Safari の許した改善後の画像 (代表の場面の expect の acceptedSha256) と、窓の部分を除いて比べた参考の数値。
// 窓の部分: ページの上の端の帯 (Safari のツールバーの影) と、どちらかが透明の画素 (ウィンドウの角の丸みの外)。合否には使わない
function wkReferences(ctx: RunContext, rows: VisualRow[]): string[] {
    const out: string[] = [];
    for (const row of rows.filter((r) => r.verdictA === '判断待ち')) {
        const sha = ctx.examples.get(`visual/${row.combo}`)?.spec.expect;
        const acceptedSha = obj(sha).acceptedSha256;
        const accepted = isSha256(acceptedSha) ? ctx.accepted.find((a) => a.sha256 === acceptedSha) : undefined;
        const head = `WKWebView ${row.combo} ${row.time}`;
        if (!accepted?.file || !row.images.improved) {
            out.push(`${head}: 比べる Safari の許した改善後の画像がない (expect の acceptedSha256 ${isSha256(acceptedSha) ? `${acceptedSha.slice(0, 12)}… の画像が置き場にない` : 'なし。Safari では U4 の線で合格した場面'})`);
            continue;
        }
        const d = windowExcludedDiff(readPng(accepted.file), readPng(fromRepo(row.images.improved)));
        const b = d.rest.bounds;
        out.push(
            `${head}: 窓の部分を除いて Safari の許した改善後の画像 (${rel(accepted.file)}、${accepted.label}) と比べると、差のある画素 ${d.rest.diffPixels}、32 を超える差 ${d.rest.strongPixels}、最大の差 ${d.rest.maxDiff}${b ? ` (差の範囲 x ${b.left}〜${b.left + b.width - 1}、y ${b.top}〜${b.top + b.height - 1})` : ''}。除いた範囲: ページの上の端 ${TOOLBAR_SHADOW_ROWS} 行 (画像の y 0〜${TOOLBAR_SHADOW_ROWS - 1}) の差 ${d.shadowBand.diffPixels} 画素 (最大 ${d.shadowBand.maxDiff})、どちらかが透明の画素の差 ${d.transparent} 画素。合否には使わない`,
        );
    }
    return out;
}

const speedWkWebView: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['fps', '無効の回']);
    const fpsRule = atLeast(example, 'fps', expect.fps);
    const panItem = baselineSpeedItem('pan-fit');
    const dragItem = baselineSpeedItem('drag-fit');
    await ctx.browsers.closeSafari();
    const reasons: string[] = [];
    const all: Record<string, SpeedRun[]> = {};
    let env: ExampleResult['env'] = { before: null, after: null };
    try {
        const wk = await ctx.browsers.wkwebview();
        env.before = await envOf(wk);
        const p = { windowId: wk.windowId, page: ctx.pages.improved, start: panItem.start, frameEstimateMs: panItem.frameEstimateMs, parking: ctx.parking };
        all['パン'] = [];
        for (let run = 1; run <= REPEAT; run += 1) all['パン'].push(await measurePan(p, panItem.pan!, run, join(dir, `pan-${run}.invalid.json`)));
        all['ドラッグ'] = [];
        for (let run = 1; run <= REPEAT; run += 1) all['ドラッグ'].push(await measureDrag({ ...p, start: dragItem.start }, dragItem.drag!, run, join(dir, `drag-${run}.invalid.json`), join(dir, 'raw', 'drag-map.png')));
        env.after = await envOf(wk);
    } finally {
        await ctx.browsers.closeWkWebView();
    }
    for (const [label, runs] of Object.entries(all)) checkFps(reasons, `${label} の fps`, runs.map((r) => r.stats.fps), fpsRule);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: Object.entries(all).map(([label, runs]) => speedLine(label, runs)).join('。'),
        numbers: Object.fromEntries(Object.entries(all).map(([label, runs]) => [label, runs.map((r) => ({ fps: r.stats.fps, p95Ms: r.stats.p95Ms, maxMs: r.stats.maxMs, ...pressRelease(r.stats), effect: r.effect }))])),
        images: [],
        crops: [],
        detail: all,
        env,
        invalidAttempts: invalidCount(Object.values(all).flat()),
        notes: [],
    };
};

// ---- 長い操作の列 ----

const W = (overrides: Partial<Weights>): Weights => ({ ...DEFAULT_WEIGHTS, ...overrides });
const W3 = W({ 'pan-os': 14, 'pan-syn': 6, 'zoom-syn': 10, 'wheel-os': 12, select: 8, recreate: 5, hover: 14, click: 12, tab: 10, minimize: 3, wait: 6 });
const AT_087: Transform = { x: -226.2, y: -1044, k: 0.87 };

// 承認したときに流した列 (records/bold-tiles.md の 7 本と records/bold-tiles-xdr.md の 3 本) と同じ種、数、区切り、重み、始めの位置、GPU の負荷。
// 頁は今のビルドの改善した描き方 (承認したときの 1 本は地を 64px 広げた形で流したが、受け入れは今の描き方で流す)
const HUNTS: Array<{ label: string; seed: number; count: number; every: number; start: Transform | null; weights: Weights; load: boolean; xdr: boolean }> = [
    { label: 'external-1', seed: 20261111, count: 60, every: 10, start: AT_087, weights: DEFAULT_WEIGHTS, load: false, xdr: false },
    { label: 'external-2', seed: 20261112, count: 120, every: 15, start: AT_087, weights: W({ 'wheel-os': 10 }), load: false, xdr: false },
    { label: 'external-3', seed: 20261113, count: 120, every: 15, start: AT_087, weights: W3, load: false, xdr: false },
    { label: 'external-4', seed: 20261114, count: 120, every: 15, start: null, weights: W({ 'pan-os': 14, 'pan-syn': 6, 'zoom-syn': 14, 'wheel-os': 14, select: 6, recreate: 5, hover: 14, click: 12, tab: 10, minimize: 3, wait: 6 }), load: false, xdr: false },
    { label: 'external-5', seed: 20261115, count: 110, every: 11, start: AT_087, weights: W3, load: true, xdr: false },
    { label: 'external-6', seed: 20261116, count: 110, every: 11, start: AT_087, weights: W3, load: true, xdr: false },
    { label: 'external-7', seed: 20261117, count: 110, every: 11, start: null, weights: W({ 'pan-os': 12, 'pan-syn': 6, 'zoom-syn': 16, 'wheel-os': 16, select: 6, recreate: 5, hover: 12, click: 10, tab: 10, minimize: 3, wait: 6 }), load: true, xdr: false },
    { label: 'xdr-1', seed: 20261121, count: 120, every: 12, start: AT_087, weights: W({ 'wheel-os': 12, select: 8, recreate: 5 }), load: false, xdr: true },
    { label: 'xdr-2', seed: 20261122, count: 120, every: 12, start: null, weights: W({ 'wheel-os': 12, select: 8, recreate: 5 }), load: false, xdr: true },
    { label: 'xdr-3', seed: 20261123, count: 120, every: 12, start: AT_087, weights: W({ 'wheel-os': 12, select: 8, recreate: 5 }), load: true, xdr: true },
];

const longOps: Handler = async (ctx, example, dir) => {
    const expect = expectKeys(example, ['太いタイルの疑い', '判定の限り']);
    if (!/^0 /.test(String(expect['太いタイルの疑い']))) throw new ExpectationError(`${example.id} の太いタイルの疑いの期待を読めません`);
    await ctx.browsers.closeSafari();
    const list = screens();
    const builtin = list.find((s) => s.left === 0 && s.top === 0);
    if (!builtin || builtin.width !== 1512 || builtin.scale !== 2) throw new EnvironmentWaitError(`内蔵の画面 (CG の (0, 0) から 1512 幅、倍率 2) が見つかりません (${JSON.stringify(list)})`);
    const summaries: HuntSummary[] = [];
    const reasons: string[] = [];
    for (const hunt of HUNTS) {
        ctx.log(`  長い操作の列 ${hunt.label} (種 ${hunt.seed}、${hunt.count} 操作)`);
        const summary = await runHunt({
            label: hunt.label,
            page: ctx.pages.improved,
            secondTab: ctx.pages.baseline,
            start: hunt.start,
            seed: hunt.seed,
            count: hunt.count,
            checkpointEvery: hunt.every,
            outDir: join(dir, hunt.label),
            width: 1600,
            height: hunt.xdr ? 858 : 896,
            left: hunt.xdr ? 40 : 1600,
            top: hunt.xdr ? 34 : 80,
            reach: hunt.xdr ? 1472 : undefined,
            weights: hunt.weights,
            osWheel: ctx.osWheel(),
            loadPage: hunt.load ? ctx.pages.baseline : undefined,
            parking: ctx.parking,
        });
        summaries.push(summary);
        for (const row of summary.rows) {
            if (row.analysis.suspect) reasons.push(`${hunt.label} 区切り ${row.checkpoint}: 太いタイルの疑い (凡例と吹き出しの外の 32 を超える差 ${row.analysis.strongOutside}、いちばん多い升 ${row.analysis.topCells[0]?.strongPixels ?? 0})`);
            if (!row.stateMatch) reasons.push(`${hunt.label} 区切り ${row.checkpoint}: 開き直した頁に同じ状態を置けなかった`);
            if (row.disturbed.length > 0) reasons.push(`${hunt.label} 区切り ${row.checkpoint}: 開き直した頁の撮影が乱れた (${row.disturbed.join('、')})`);
        }
        ctx.log(`    疑い ${summary.suspects.length}、区切り ${summary.rows.length}、無効の回 ${summary.invalid.length}、${Math.round(summary.durationMs / 60000)} 分`);
    }
    const rows = summaries.flatMap((s) => s.rows);
    const ops = summaries.reduce((n, s) => n + s.count, 0);
    return {
        verdict: reasons.length === 0 ? '通過' : '失敗',
        reasons,
        summary: `${summaries.length} 本 (${ops} 操作、区切り ${rows.length})、太いタイルの疑い ${rows.filter((r) => r.analysis.suspect).length}、凡例と吹き出しの外の 32 を超える差の最大 ${Math.max(0, ...rows.map((r) => r.analysis.strongOutside))}、差のある画素の最大 ${Math.max(0, ...rows.map((r) => r.analysis.diffPixels))}`,
        numbers: { runs: summaries.map((s) => ({ label: s.label, seed: s.seed, ops: s.count, checkpoints: s.rows.length, suspects: s.suspects.length, invalid: s.invalid.length, maxStrongOutside: Math.max(0, ...s.rows.map((r) => r.analysis.strongOutside)), maxDiffPixels: Math.max(0, ...s.rows.map((r) => r.analysis.diffPixels)), minutes: Math.round(s.durationMs / 6000) / 10 })) },
        images: [],
        crops: rows.flatMap((r) => r.crops.map(rel)),
        detail: { summaries },
        invalidAttempts: summaries.reduce((n, s) => n + s.invalid.length, 0),
        notes: [`判定の限り: ${String(expect['判定の限り'])} (計画の G3。数値が緑というだけで解消とはみなさない)`],
    };
};

// ---- 例の名前と回し方 ----

export const HANDLERS: Record<string, Handler> = {
    'speed/pan-fit': pan,
    'speed/pan-0.15': pan,
    'speed/pan-0.3': pan,
    'speed/pan-1': pan,
    'speed/drag-fit': dragFit,
    'speed/zoom-fit-view': zoomLod,
    'speed/zoom-0.15-view': zoomLod,
    'speed/zoom-fit-edit': zoomLod,
    'speed/zoom-0.15-edit': zoomLod,
    'speed/zoom-os-wheel': zoomOsWheel,
    'speed/zoom-0.3-in': zoom03In,
    'speed/zoom-no-lod': zoomNoLod,
    'speed/lod-settle-frame': lodSettleFrame,
    ...Object.fromEntries(REPRESENTATIVE.map((name) => [`visual/${name}`, representative])),
    ...Object.fromEntries(EDIT_CHECK.map((name) => [`visual/${name}`, editCheck])),
    'visual/static-8': static8,
    'visual/lod-zoom': lodZoom,
    'visual/lod-after': lodAfter,
    'visual/all-scenes': allScenes,
    'visual/dpr-1': dpr1,
    'speed/wkwebview': speedWkWebView,
    'visual/other-browsers': otherBrowsers,
    'visual/long-ops': longOps,
};

// 回す順 (Safari の例を先に、確認用の WKWebView のアプリ、Chrome と Firefox、ウィンドウを別に開く長い操作の列を最後に)
export const ORDER = Object.keys(HANDLERS);

// 例を 1 つ回す。道具の誤りと期待の読めない例は失敗、環境待ちは環境待ちとして結果にする
export async function runExample(ctx: RunContext, example: Example, dir: string): Promise<ExampleResult> {
    const started = Date.now();
    const handler = HANDLERS[example.id];
    const base = { id: example.id, startedAt: new Date(started).toISOString(), runAt: new Date(started).toISOString() };
    if (!handler) return { ...base, verdict: '失敗', reasons: ['道具がこの例の回し方を持っていません'], summary: '', numbers: {}, images: [], crops: [], detail: null, env: { before: null, after: null }, invalidAttempts: 0, notes: [], durationMs: 0 };
    try {
        const result = await handler(ctx, example, dir);
        return { ...base, ...result, env: result.env ?? { before: null, after: null }, durationMs: Date.now() - started };
    } catch (error) {
        const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        const verdict: Verdict = error instanceof EnvironmentWaitError ? '環境待ち' : '失敗';
        return { ...base, verdict, reasons: [message], summary: '', numbers: {}, images: [], crops: [], detail: { error: error instanceof Error ? error.stack : String(error) }, env: { before: null, after: null }, invalidAttempts: 0, notes: [], durationMs: Date.now() - started };
    }
}

export const resultFile = (out: string, id: string): string => join(out, 'examples', id, 'result.json');

export function readResult(out: string, id: string): ExampleResult | null {
    const file = resultFile(out, id);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ExampleResult) : null;
}

