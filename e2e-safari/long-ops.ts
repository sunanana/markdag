// 長い操作の列のあとに、描いた順のたまりで絵が崩れない (太く描かれるタイルが出ない) ことを確かめる部品 (例 visual/long-ops)。
// 種から決まる乱数の列に、パン (cliclick の本物のドラッグと合成のイベント)、ズーム (合成のホイールと os-wheel の本物の OS のスクロール)、
// 本物のマウスで乗せる、押す、詳細の文字をなぞって選ぶ、2 つ目のタブへ切り替えて戻す、ウィンドウをしまって戻す、外の層を作り直す、待ち、を混ぜる。
// 区切りごとにマウスを置き場所へ戻して改善した描き方のまま撮り (A)、列のあと区切りごとに頁を開き直して同じ状態 (表示の位置、閉じた枝の移り変わり、
// 吹き出し) を公開の API で置いて撮り (R)、A と R を比べる。凡例と吹き出しの外の 32 を超える差が 1,000 画素以上か、128 画素四方の升で 300 以上なら
// 太いタイルの疑いとする (records/bold-tiles.md の判定)。押す点は頁の中の要素から実行のときに決め、送った列のファイルに残す。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { capturePage } from './capture';
import { compareImages, cropScaled, fileSha256, type Box } from './compare';
import { screenMapOf, sendDrag, toScreen, type ScreenMap } from './drag';
import { CLICLICK, cliclickPoint, disturbances, EnvironmentWaitError, ensureFrontAt60, gpuUtilization, mousePosition, recordEnvironment, snapshot, writeJson, type Snapshot } from './env';
import { readPng, writePng, type Image } from './png';
import { addTab, bringToFront, callProbe, closeWindow, evalJson, miniaturize, openWindow, runJs, showTab, sleep, waitForProbe } from './safari';
import { insideWindow, shotState, type ShotState, type Transform } from './scenes';

// ---- 太いタイルの疑いの判定 ----

export interface BoldAnalysis {
    width: number;
    height: number;
    diffPixels: number;
    strongPixels: number;
    maxDiff: number;
    // 除いた所 (凡例と吹き出し) の外の 32 を超える差
    strongOutside: number;
    // 128 画素四方の升ごとの 32 を超える差 (除いた所の外)。多い順に 5 つ
    topCells: Array<{ left: number; top: number; strongPixels: number }>;
    suspect: boolean;
}

export const BOLD_RULE = { strong: 32, outside: 1000, cell: 128, cellStrong: 300 } as const;

export function analyzeBold(a: Image, b: Image, exclude: Box[]): BoldAnalysis {
    if (a.width !== b.width || a.height !== b.height) throw new Error(`画像の寸法が違います (${a.width}x${a.height} と ${b.width}x${b.height})`);
    const { width, height } = a;
    const cellsX = Math.ceil(width / BOLD_RULE.cell);
    const cells = new Array<number>(cellsX * Math.ceil(height / BOLD_RULE.cell)).fill(0);
    const excluded = (x: number, y: number): boolean => exclude.some((r) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height);
    let diffPixels = 0;
    let strongPixels = 0;
    let strongOutside = 0;
    let maxDiff = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const i = (y * width + x) * 4;
            let d = 0;
            for (let c = 0; c < 4; c += 1) d = Math.max(d, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
            if (d === 0) continue;
            diffPixels += 1;
            maxDiff = Math.max(maxDiff, d);
            if (d <= BOLD_RULE.strong) continue;
            strongPixels += 1;
            if (excluded(x, y)) continue;
            strongOutside += 1;
            const cell = Math.floor(y / BOLD_RULE.cell) * cellsX + Math.floor(x / BOLD_RULE.cell);
            cells[cell] = (cells[cell] ?? 0) + 1;
        }
    }
    const topCells = cells
        .map((count, index) => ({ left: (index % cellsX) * BOLD_RULE.cell, top: Math.floor(index / cellsX) * BOLD_RULE.cell, strongPixels: count }))
        .filter((c) => c.strongPixels > 0)
        .sort((p, q) => q.strongPixels - p.strongPixels)
        .slice(0, 5);
    return { width, height, diffPixels, strongPixels, maxDiff, strongOutside, topCells, suspect: strongOutside >= BOLD_RULE.outside || (topCells[0]?.strongPixels ?? 0) >= BOLD_RULE.cellStrong };
}

// 凡例と吹き出しの矩形 (CSS px) を画像の画素の矩形にする (縁に 4 CSS px の余白)
export function overlayBoxes(state: ShotState, dpr: number): Box[] {
    return [state.layout.legend, state.layout.popover]
        .filter((r): r is NonNullable<typeof r> => !!r)
        .map((r) => ({ left: Math.floor((r.left - 4) * dpr), top: Math.floor((r.top - 4) * dpr), width: Math.ceil((r.width + 8) * dpr), height: Math.ceil((r.height + 8) * dpr) }));
}

function writeSuspectCrops(a: Image, b: Image, analysis: BoldAnalysis, prefix: string): string[] {
    const cell = analysis.topCells[0];
    if (!cell) return [];
    const size = 512;
    const box = { left: Math.max(0, Math.min(a.width - size, cell.left + BOLD_RULE.cell / 2 - size / 2)), top: Math.max(0, Math.min(a.height - size, cell.top + BOLD_RULE.cell / 2 - size / 2)), width: size, height: size };
    const files = [`${prefix}-A.png`, `${prefix}-R.png`, `${prefix}-diff.png`];
    writePng(files[0]!, cropScaled(a, box, 1));
    writePng(files[1]!, cropScaled(b, box, 1));
    writePng(files[2]!, cropScaled(compareImages(a, b).diff, box, 1));
    return files;
}

// ---- 操作の列 ----

export function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// details-plain はタスクでないノードの詳細 (タスクのノードの詳細を押すとタスクが切り替わり文書が変わるので、選ぶ操作はこちらだけを使う)
type TargetKind = 'content' | 'details' | 'details-plain' | 'edge' | 'fold' | 'note' | 'blank';

export type HuntOp =
    | { kind: 'pan-os'; x: number; y: number; dx: number; dy: number; steps: number }
    | { kind: 'pan-syn'; x: number; y: number; dx: number; dy: number; steps: number }
    | { kind: 'zoom-syn'; x: number; y: number; deltaY: number; events: number; direction: 'in' | 'out' | 'free' }
    | { kind: 'wheel-os'; x: number; y: number; dy: number; events: number; intervalMs: number }
    | { kind: 'hover'; target: TargetKind; pick: number; waitMs: number }
    | { kind: 'click'; target: TargetKind; pick: number; waitMs: number }
    | { kind: 'select'; pick: number; dx: number; dy: number; waitMs: number }
    | { kind: 'tab'; holdMs: number }
    // 外の層 (.mdag-pan) の合成の層を作り直す (頁の中で will-change を auto にして frames コマ待ち、元に戻す)
    | { kind: 'recreate'; frames: number }
    | { kind: 'minimize'; holdMs: number }
    | { kind: 'wait'; ms: number };

export type Weights = Record<HuntOp['kind'], number>;

export const DEFAULT_WEIGHTS: Weights = { 'pan-os': 16, 'pan-syn': 8, 'zoom-syn': 14, 'wheel-os': 0, select: 0, recreate: 0, hover: 16, click: 14, tab: 10, minimize: 4, wait: 8 };

export function planHunt(options: { seed: number; count: number; width: number; height: number; margin: number; weights: Weights }): { version: 1; generator: 'mulberry32'; options: typeof options; ops: HuntOp[] } {
    const random = mulberry32(options.seed);
    const between = (min: number, max: number): number => Math.round(min + random() * (max - min));
    const sign = (): number => (random() < 0.5 ? -1 : 1);
    const point = (): { x: number; y: number } => ({ x: between(options.margin, options.width - options.margin), y: between(options.margin, options.height - options.margin) });
    const kinds = Object.keys(options.weights) as Array<HuntOp['kind']>;
    const total = kinds.reduce((sum, k) => sum + options.weights[k], 0);
    const choose = (): HuntOp['kind'] => {
        let roll = random() * total;
        for (const k of kinds) {
            roll -= options.weights[k];
            if (roll < 0) return k;
        }
        return 'wait';
    };
    const targetOf = (table: Array<[TargetKind, number]>): TargetKind => {
        const sum = table.reduce((s, [, w]) => s + w, 0);
        let roll = random() * sum;
        for (const [k, w] of table) {
            roll -= w;
            if (roll < 0) return k;
        }
        return table[0]![0];
    };
    const ops: HuntOp[] = [];
    for (let i = 0; i < options.count; i += 1) {
        const kind = choose();
        if (kind === 'pan-os' || kind === 'pan-syn') {
            const from = point();
            const dx = Math.max(options.margin, Math.min(options.width - options.margin, from.x + sign() * between(40, 500))) - from.x;
            const dy = Math.max(options.margin, Math.min(options.height - options.margin, from.y + sign() * between(20, 300))) - from.y;
            ops.push({ kind, ...from, dx, dy, steps: between(6, 24) });
        } else if (kind === 'zoom-syn') {
            ops.push({ kind, ...point(), deltaY: between(2, 12), events: between(3, 18), direction: 'free' });
        } else if (kind === 'wheel-os') {
            ops.push({ kind, ...point(), dy: between(2, 14), events: between(5, 40), intervalMs: 8 });
        } else if (kind === 'hover') {
            ops.push({ kind, target: targetOf([['content', 3], ['details', 3], ['edge', 3], ['fold', 1], ['note', 1]]), pick: random(), waitMs: between(300, 1500) });
        } else if (kind === 'click') {
            ops.push({ kind, target: targetOf([['edge', 4], ['fold', 3], ['note', 2], ['blank', 2]]), pick: random(), waitMs: between(500, 1800) });
        } else if (kind === 'select') {
            ops.push({ kind, pick: random(), dx: between(20, 260), dy: between(0, 140), waitMs: between(500, 2500) });
        } else if (kind === 'recreate') {
            ops.push({ kind, frames: between(1, 30) });
        } else if (kind === 'tab') {
            ops.push({ kind, holdMs: between(1500, 5000) });
        } else if (kind === 'minimize') {
            ops.push({ kind, holdMs: between(2000, 5000) });
        } else {
            ops.push({ kind: 'wait', ms: between(300, 3000) });
        }
    }
    return { version: 1, generator: 'mulberry32', options, ops };
}

// 頁の中で、種類の要素から pick (0〜1) で 1 つ選び、elementFromPoint がその要素 (かその中) を返す点を探す。見つからなければ null。
// reach: 本物の入力が届く右の端 (ページの CSS px)
const targetJs = (kind: TargetKind, pick: number, margin: number, reach?: number): string => `(function () {
    var width = Math.min(innerWidth, ${reach ?? 'Infinity'}), height = innerHeight, m = ${margin};
    var viewport = document.querySelector('.mdag-viewport');
    var view = window.markdagStandalone && window.markdagStandalone.view;
    var k = view ? view.getTransform().k : 1;
    var inside = function (p) { return p.x >= m && p.x <= width - m && p.y >= m && p.y <= height - m; };
    var visible = function (el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > m && r.bottom > m && r.left < width - m && r.top < height - m; };
    var rectPoints = function (el) {
        var r = el.getBoundingClientRect(), out = [];
        [0.5, 0.3, 0.7, 0.15, 0.85].forEach(function (fx) { [0.5, 0.3, 0.7, 0.15, 0.85].forEach(function (fy) { out.push({ x: Math.round(r.left + r.width * fx), y: Math.round(r.top + r.height * fy) }); }); });
        return out;
    };
    var pathPoints = function (el) {
        var out = [], svg = el.ownerSVGElement, length = el.getTotalLength();
        if (!svg || !(length > 0)) return out;
        var o = svg.getBoundingClientRect();
        for (var i = 1; i < 30; i += 1) {
            var p = el.getPointAtLength(length * i / 30), x = o.left + p.x * k, y = o.top + p.y * k;
            out.push({ x: Math.round(x), y: Math.round(y) }, { x: Math.floor(x), y: Math.floor(y) }, { x: Math.ceil(x), y: Math.ceil(y) });
        }
        return out;
    };
    var kind = ${JSON.stringify(kind)};
    if (kind === 'blank') {
        for (var tries = 0; tries < 400; tries += 1) {
            var seed = (${pick} * 9973 + tries * 0.6180339887) % 1;
            var p = { x: Math.round(m + seed * (width - 2 * m)), y: Math.round(m + ((seed * 7919) % 1) * (height - 2 * m)) };
            if (document.elementFromPoint(p.x, p.y) === viewport) return { x: p.x, y: p.y, what: 'viewport' };
        }
        return null;
    }
    var selector = { content: '.mdag-node:not([data-task]) .mdag-content', details: '.mdag-node .mdag-details', 'details-plain': '.mdag-node:not([data-task]) .mdag-details', edge: 'path.mdag-edge-hit', fold: '.mdag-fold', note: '.mdag-note-mark' }[kind];
    var list = Array.prototype.filter.call(document.querySelectorAll(selector), visible);
    if (list.length === 0) return null;
    var start = Math.floor(${pick} * list.length);
    for (var n = 0; n < Math.min(list.length, 12); n += 1) {
        var el = list[(start + n) % list.length];
        var points = kind === 'edge' ? pathPoints(el) : rectPoints(el);
        for (var j = 0; j < points.length; j += 1) {
            var q = points[j];
            if (!inside(q)) continue;
            var hit = document.elementFromPoint(q.x, q.y);
            if (hit && (hit === el || el.contains(hit))) {
                var node = el.closest ? el.closest('.mdag-node') : null;
                return { x: q.x, y: q.y, what: (el.getAttribute('class') || el.tagName) + (node ? ' node ' + node.dataset.id : '') };
            }
        }
    }
    return null;
})()`;

// 撮る前に外す強調と、残っていてはいけない状態
const HIGHLIGHT_JS = `(function () {
    var root = document.querySelector('.markdag');
    return { edgeSelected: !!root && root.hasAttribute('data-edge-selected'), faded: document.querySelectorAll('.mdag-node[data-faded]').length };
})()`;

interface Highlight {
    edgeSelected: boolean;
    faded: number;
}

// ---- 区切りで撮る前のマウスの置き場所 ----

// 区切りの絵 (A) は、マウスが図の外の置き場所にあることが前提。置き場所へ動かす cliclick が効かずにマウスが線の上に残ると、
// 乗せたときの強調が A にだけ入り、開き直した頁の絵 (R) との差が太いタイルの疑いに見える。
// そこで置き場所へ動かしたあとに位置を読み直し、違えば動かし直す (retries 回まで、間に waitMs)。
// それでも違えば乱れの理由を返す (区切りが理由を返すと、その回を乱れとして流し直す)。
// 図の中の :hover の残りは見ない。Safari はマウスがウィンドウの外へ出ても図の要素の :hover を残すので、置き場所にあっても毎回残る
export const PARKING_RETRY = { retries: 2, waitMs: 300 } as const;

export interface ParkingProbe {
    mouse: () => { x: number; y: number };
    move: () => void;
    wait: (ms: number) => Promise<void>;
}

export const atPoint = (p: { x: number; y: number }, q: { x: number; y: number }): boolean => Math.round(p.x) === Math.round(q.x) && Math.round(p.y) === Math.round(q.y);

export async function ensureParked(probe: ParkingProbe, parking: { x: number; y: number }, retry: { retries: number; waitMs: number } = PARKING_RETRY): Promise<{ retries: number; reason: string | null }> {
    let retries = 0;
    for (;;) {
        const mouse = probe.mouse();
        const problem = atPoint(mouse, parking) ? null : `マウスが置き場所 (${parking.x},${parking.y}) へ動かなかった (今 ${mouse.x},${mouse.y}、動かし直し ${retries} 回)`;
        if (problem === null || retries >= retry.retries) return { retries, reason: problem };
        probe.move();
        retries += 1;
        await probe.wait(retry.waitMs);
    }
}

const transformOf = (windowId: number): Transform | null => evalJson<Transform | null>(windowId, 'window.markdagStandalone.view.getTransform()');

const cliclick = (...commands: string[]): void => {
    execFileSync(CLICLICK, ['-w', '20', ...commands]);
};

export interface HuntOptions {
    label: string;
    page: string;
    secondTab: string | null;
    start: Transform | null;
    seed: number;
    count: number;
    checkpointEvery: number;
    outDir: string;
    width: number;
    height: number;
    left: number;
    top: number;
    // 本物の入力 (押す、乗せる、ドラッグ、OS のスクロール) が届く右の端 (ページの CSS px)。2 つの画面にまたがるウィンドウは、
    // 「ディスプレイごとに個別の操作スペース」が入のとき 1 つの画面にしか描かれず、はみ出した所を押すと隣の画面のものに当たるため
    reach?: number;
    weights: Weights;
    osWheel: string;
    // GPU に負荷をかける 2 つ目の計測用のウィンドウの頁 (列を流す間、その図の倍率を毎コマ変え続ける)
    loadPage?: string;
    parking: { x: number; y: number };
}

interface SentHuntOp {
    index: number;
    op: HuntOp;
    startedAtMs: number;
    endedAtMs: number;
    before: Transform | null;
    after: Transform | null;
    target?: { x: number; y: number; what: string; screen: { x: number; y: number } } | null;
    drag?: unknown;
    disturbed: string[];
    afterSnapshot: Snapshot;
}

interface Checkpoint {
    index: number;
    afterOp: number;
    state: ShotState;
    highlight: Highlight;
    // 撮る前に置き場所へ動かし直した回数
    parkingRetries: number;
    selectionCleared: number;
    foldHistory: number[][];
    image: string;
    sha256: string;
}

async function settleFrames(windowId: number, frames: number): Promise<void> {
    await callProbe(windowId, 'settle', [frames], { expectedMs: frames * 17 });
}

async function playHunt(windowId: number, ops: HuntOp[], options: HuntOptions, map: ScreenMap): Promise<{ sent: SentHuntOp[]; checkpoints: Checkpoint[]; disturbed: string[] }> {
    const t0 = Date.now();
    const sent: SentHuntOp[] = [];
    const checkpoints: Checkpoint[] = [];
    // 閉じた枝の組の移り変わり。開閉で線の要素が外れて付け直されると、線の描く順が開き直した頁と変わるので、開き直した頁でも同じ順に setFolded を重ねる
    const foldHistory: number[][] = [];
    const noteFolds = (): void => {
        const folded = evalJson<number[]>(windowId, 'window.markdagStandalone.view.getFolded()');
        if (JSON.stringify(foldHistory.at(-1) ?? []) !== JSON.stringify(folded)) foldHistory.push(folded);
    };
    let previous = snapshot();
    const shotsDir = join(options.outDir, 'shots');
    mkdirSync(join(shotsDir, 'raw'), { recursive: true });
    const parking = options.parking;
    const parkingProbe: ParkingProbe = {
        mouse: mousePosition,
        move: () => cliclick(`m:${cliclickPoint(parking)}`),
        wait: sleep,
    };

    const checkpoint = async (afterOp: number): Promise<string[]> => {
        const index = checkpoints.length;
        cliclick(`m:${cliclickPoint(parking)}`);
        await sleep(600);
        let parked = await ensureParked(parkingProbe, parking);
        let parkingRetries = parked.retries;
        if (parked.reason) return [`区切り ${index} の撮影の前: ${parked.reason}`];
        let highlight = evalJson<Highlight>(windowId, HIGHLIGHT_JS);
        if (highlight.edgeSelected || highlight.faded > 0) {
            const blank = evalJson<{ x: number; y: number } | null>(windowId, targetJs('blank', 0.37, 60, options.reach));
            if (blank) {
                cliclick(`c:${cliclickPoint(toScreen(map, blank))}`, `m:${cliclickPoint(parking)}`);
                await sleep(800);
                parked = await ensureParked(parkingProbe, parking);
                parkingRetries += parked.retries;
                if (parked.reason) return [`区切り ${index} の撮影の前 (何もない所を押したあと): ${parked.reason}`];
            }
            highlight = evalJson<Highlight>(windowId, HIGHLIGHT_JS);
        }
        const selection = evalJson<string>(windowId, '(function () { const s = String(window.getSelection() || ""); window.getSelection().removeAllRanges(); return s; })()');
        await settleFrames(windowId, 5);
        await sleep(400);
        const before = snapshot();
        const state = shotState(windowId);
        const image = join(shotsDir, `A-${index}.png`);
        capturePage(windowId, { file: image, rawFile: join(shotsDir, 'raw', `A-${index}.window.png`) });
        checkpoints.push({ index, afterOp, state, foldHistory: foldHistory.map((f) => [...f]), highlight, parkingRetries, selectionCleared: selection.length, image, sha256: fileSha256(readFileSync(image)) });
        const after = snapshot();
        previous = after;
        const reasons = disturbances(before, after, { windowId, input: 'none' });
        // 確かめてから撮り始めるまでの間にマウスが置き場所を離れていないか (撮る間に動いていないかは disturbances が見る)
        return atPoint(before.mouse, parking) ? reasons : [`区切り ${index} の撮影の前: 撮り始めのマウスが置き場所 (${parking.x},${parking.y}) にない (今 ${before.mouse.x},${before.mouse.y})`, ...reasons];
    };

    for (const [index, op] of ops.entries()) {
        const startedAtMs = Date.now() - t0;
        const before = op.kind === 'tab' || op.kind === 'minimize' || op.kind === 'wait' || op.kind === 'recreate' ? null : transformOf(windowId);
        let target: SentHuntOp['target'];
        let drag: unknown;
        let input: 'none' | 'os' = 'none';
        let expectedMouse: { x: number; y: number } | undefined;
        switch (op.kind) {
            case 'pan-os': {
                const d = sendDrag(map, { from: { x: op.x, y: op.y }, to: { x: op.x + op.dx, y: op.y + op.dy }, steps: op.steps, holdAfterPressMs: 150, holdBeforeReleaseMs: 400 });
                drag = d;
                input = 'os';
                expectedMouse = d.screenTo;
                await settleFrames(windowId, 4);
                break;
            }
            case 'pan-syn':
                await callProbe(windowId, 'pan', [{ x: op.x, y: op.y, stepX: op.dx / op.steps, stepY: op.dy / op.steps, frames: op.steps }], { expectedMs: op.steps * 17 });
                await settleFrames(windowId, 2);
                break;
            case 'zoom-syn': {
                // 倍率をユーザーが触った辺り (0.5〜1.4) に保つ: 低すぎれば寄せ、高すぎれば引く
                const k = before?.k ?? 1;
                const direction = k < 0.5 ? -1 : k > 1.4 ? 1 : op.x % 2 === 0 ? -1 : 1;
                await callProbe(windowId, 'zoom', [{ x: op.x, y: op.y, deltaY: direction * op.deltaY, frames: op.events }], { expectedMs: op.events * 17 });
                await settleFrames(windowId, 2);
                break;
            }
            case 'wheel-os': {
                const k = before?.k ?? 1;
                // 縦の量が正だと寄せ、負だと引く
                const direction = k < 0.5 ? 1 : k > 1.2 ? -1 : op.y % 2 === 0 ? 1 : -1;
                const screen = toScreen(map, { x: op.x, y: op.y });
                execFileSync(options.osWheel, [String(screen.x), String(screen.y), String(direction * op.dy), String(op.events), String(op.intervalMs)]);
                target = { x: op.x, y: op.y, what: `wheel ${direction * op.dy} x ${op.events}`, screen };
                input = 'os';
                expectedMouse = screen;
                await sleep(300);
                await settleFrames(windowId, 4);
                break;
            }
            case 'hover':
            case 'click': {
                const found = evalJson<{ x: number; y: number; what: string } | null>(windowId, targetJs(op.target, op.pick, 40, options.reach));
                if (found) {
                    const screen = toScreen(map, found);
                    target = { ...found, screen };
                    cliclick(op.kind === 'hover' ? `m:${cliclickPoint(screen)}` : `c:${cliclickPoint(screen)}`);
                    input = 'os';
                    expectedMouse = screen;
                } else {
                    target = null;
                }
                await sleep(op.waitMs);
                await settleFrames(windowId, 2);
                break;
            }
            case 'select': {
                const found = evalJson<{ x: number; y: number; what: string } | null>(windowId, targetJs('details-plain', op.pick, 40, options.reach));
                if (found) {
                    const to = { x: Math.min((options.reach ?? options.width) - 40, found.x + op.dx), y: Math.min(options.height - 40, found.y + op.dy) };
                    const d = sendDrag(map, { from: { x: found.x, y: found.y }, to, steps: 8, holdAfterPressMs: 100, holdBeforeReleaseMs: 200 });
                    drag = d;
                    target = { ...found, screen: d.screenFrom };
                    input = 'os';
                    expectedMouse = d.screenTo;
                } else {
                    target = null;
                }
                await sleep(op.waitMs);
                await settleFrames(windowId, 2);
                break;
            }
            case 'recreate':
                runJs(windowId, "document.querySelector('.mdag-pan').style.willChange = 'auto'; 'ok'");
                await settleFrames(windowId, op.frames);
                runJs(windowId, "document.querySelector('.mdag-pan').style.willChange = ''; 'ok'");
                await settleFrames(windowId, 4);
                break;
            case 'tab':
                showTab(windowId, 2);
                await sleep(op.holdMs);
                showTab(windowId, 1);
                await sleep(600);
                await settleFrames(windowId, 4);
                break;
            case 'minimize':
                miniaturize(windowId, true);
                await sleep(op.holdMs);
                miniaturize(windowId, false);
                await sleep(800);
                bringToFront(windowId);
                await sleep(400);
                await settleFrames(windowId, 4);
                break;
            case 'wait':
                await sleep(op.ms);
                break;
        }
        const after = op.kind === 'wait' ? null : transformOf(windowId);
        const current = snapshot();
        const disturbed = disturbances(previous, current, { windowId, input, expectedMouse });
        previous = current;
        noteFolds();
        sent.push({ index, op, startedAtMs, endedAtMs: Date.now() - t0, before, after, target, drag, disturbed, afterSnapshot: current });
        if (disturbed.length > 0) return { sent, checkpoints, disturbed };
        if ((index + 1) % options.checkpointEvery === 0 || index === ops.length - 1) {
            const reasons = await checkpoint(index);
            if (reasons.length > 0) return { sent, checkpoints, disturbed: reasons };
        }
    }
    return { sent, checkpoints, disturbed: [] };
}

// 区切りの状態を、開き直した頁に公開の API で置く (閉じた枝の移り変わり、表示の位置、吹き出し)
async function placeState(windowId: number, state: ShotState, foldHistory: number[][]): Promise<void> {
    const history = foldHistory.length > 0 ? foldHistory : state.folded.length > 0 ? [state.folded] : [];
    for (const folded of history) {
        runJs(windowId, `window.markdagStandalone.view.setOptions({ animate: false }); window.markdagStandalone.view.setFolded(${JSON.stringify(folded)}); "ok"`);
        await settleFrames(windowId, 2);
    }
    if (state.transform) {
        runJs(windowId, `window.markdagStandalone.view.setTransform(${JSON.stringify(state.transform)}); "ok"`);
        await settleFrames(windowId, 2);
    }
    if (state.popover !== null) {
        evalJson(windowId, `(function () { const mark = document.querySelector('.mdag-node[data-id="${state.popover}"] .mdag-note-mark'); if (mark) mark.click(); return true; })()`);
        await settleFrames(windowId, 2);
    }
}

const sameState = (a: ShotState, b: ShotState): boolean => JSON.stringify({ t: a.transform, f: a.folded, p: a.popover }) === JSON.stringify({ t: b.transform, f: b.folded, p: b.popover });

export interface HuntRow {
    checkpoint: number;
    afterOp: number;
    stateMatch: boolean;
    a: string;
    r: string;
    analysis: BoldAnalysis;
    crops: string[];
    disturbed: string[];
    // A を撮る前に置き場所へ動かし直した回数
    parkingRetries: number;
}

export interface HuntSummary {
    label: string;
    seed: number;
    count: number;
    checkpointEvery: number;
    window: { left: number; top: number; width: number; height: number; reach: number | null; tabs: number };
    loadPage: string | null;
    gpuDuringOps: Array<number | null>;
    durationMs: number;
    invalid: Array<{ attempt: number; reasons: string[] }>;
    opsByKind: Record<string, number>;
    targetsMissed: number;
    suspects: number[];
    rows: HuntRow[];
    envBefore: unknown;
    envAfter: unknown;
}

// 計測用のウィンドウを開いて (2 つ目のタブもあれば開いて) 列を流し、区切りごとに開き直した頁と比べ、閉じるまでを全部やる
export async function runHunt(options: HuntOptions): Promise<HuntSummary> {
    mkdirSync(options.outDir, { recursive: true });
    const plan = planHunt({ seed: options.seed, count: options.count, width: Math.min(options.width, options.reach ?? options.width), height: options.height, margin: 60, weights: options.weights });
    writeJson(join(options.outDir, 'ops-plan.json'), plan);
    const parking = options.parking;
    const windowId = await openWindow(options.page, { left: options.left, top: options.top, width: options.width, height: options.height });
    const started = Date.now();
    const loadWindows: number[] = [];
    const gpuSamples: Array<number | null> = [];
    try {
        await waitForProbe(windowId);
        if (insideWindow(windowId, parking)) throw new Error(`マウスの置き場所 (${parking.x},${parking.y}) が計測用のウィンドウの上にあります`);
        if (insideWindow(windowId, mousePosition())) cliclick(`m:${cliclickPoint(parking)}`);
        if (options.secondTab) await addTab(windowId, options.secondTab, options.width, options.height);
        const envBefore = { front: await ensureFrontAt60(windowId), env: await recordEnvironment(windowId) };
        let loadId: number | null = null;
        if (options.loadPage) {
            loadId = await openWindow(options.loadPage, { left: 1600 + options.width + 20, top: 80, width: 1200, height: 700 });
            loadWindows.push(loadId);
            await waitForProbe(loadId);
            bringToFront(windowId);
            await sleep(500);
        }
        const load = (on: boolean): void => {
            if (loadId === null) return;
            runJs(
                loadId,
                on
                    ? '(function () { const v = window.markdagStandalone.view; const t = v.getTransform(); let i = 0; window.__load = true; const step = () => { if (!window.__load) return; i += 1; v.setTransform({ x: t.x, y: t.y, k: t.k * (1 + 0.15 * Math.sin(i / 7)) }); requestAnimationFrame(step); }; requestAnimationFrame(step); return "on"; })()'
                    : '(function () { window.__load = false; return "off"; })()',
            );
        };
        const reload = async (): Promise<void> => {
            runJs(windowId, `location.href = ${JSON.stringify(pathToFileURL(options.page).href)}; "ok"`);
            await sleep(800);
            await waitForProbe(windowId);
            await settleFrames(windowId, 10);
            await ensureFrontAt60(windowId);
        };
        const invalid: Array<{ attempt: number; reasons: string[] }> = [];
        let result: Awaited<ReturnType<typeof playHunt>> | null = null;
        for (let attempt = 1; attempt <= 2 && !result; attempt += 1) {
            try {
                await reload();
            } catch (error) {
                if (!(error instanceof EnvironmentWaitError)) throw error;
                invalid.push({ attempt, reasons: [error.message] });
                continue;
            }
            if (options.start) {
                runJs(windowId, `window.markdagStandalone.view.setTransform(${JSON.stringify(options.start)}); "ok"`);
                await settleFrames(windowId, 10);
            }
            const map = screenMapOf(windowId, capturePage(windowId, { file: join(options.outDir, 'shots', 'raw', 'map.png') }));
            load(true);
            const gpuDuring: Array<number | null> = [];
            const gpuTimer = setInterval(() => gpuDuring.push(gpuUtilization()), 15_000);
            const played = await playHunt(windowId, plan.ops, options, map).finally(() => {
                clearInterval(gpuTimer);
                load(false);
            });
            gpuSamples.push(...gpuDuring);
            if (played.disturbed.length > 0) {
                writeJson(join(options.outDir, `ops-sent.invalid-${attempt}.json`), { ...played, map, at: new Date().toISOString() });
                invalid.push({ attempt, reasons: played.disturbed });
                continue;
            }
            writeJson(join(options.outDir, 'ops-sent.json'), { plan: plan.options, start: options.start, map, parking, sent: played.sent });
            result = played;
        }
        if (!result) throw new EnvironmentWaitError(`操作の列が 2 回とも乱れました (${invalid.map((i) => i.reasons.join('、')).join(' / ')})`);

        const rows: HuntRow[] = [];
        mkdirSync(join(options.outDir, 'crops'), { recursive: true });
        mkdirSync(join(options.outDir, 'diff'), { recursive: true });
        for (const cp of result.checkpoints) {
            await reload();
            await placeState(windowId, cp.state, cp.foldHistory);
            await sleep(600);
            await settleFrames(windowId, 5);
            const before = snapshot();
            const state = shotState(windowId);
            const image = join(options.outDir, 'shots', `R-${cp.index}.png`);
            capturePage(windowId, { file: image, rawFile: join(options.outDir, 'shots', 'raw', `R-${cp.index}.window.png`) });
            const reasons = disturbances(before, snapshot(), { windowId, input: 'none' });
            const a = readPng(cp.image);
            const b = readPng(image);
            const dpr = a.width / options.width;
            const analysis = analyzeBold(a, b, [...overlayBoxes(cp.state, dpr), ...overlayBoxes(state, dpr)]);
            const crops = analysis.suspect || analysis.strongOutside > 0 ? writeSuspectCrops(a, b, analysis, join(options.outDir, 'crops', `cp-${cp.index}`)) : [];
            if (analysis.suspect) writePng(join(options.outDir, 'diff', `cp-${cp.index}.png`), compareImages(a, b).diff);
            rows.push({ checkpoint: cp.index, afterOp: cp.afterOp, stateMatch: sameState(cp.state, state), a: cp.image, r: image, analysis, crops, disturbed: reasons, parkingRetries: cp.parkingRetries });
        }
        const summary: HuntSummary = {
            label: options.label,
            seed: options.seed,
            count: options.count,
            checkpointEvery: options.checkpointEvery,
            window: { left: options.left, top: options.top, width: options.width, height: options.height, reach: options.reach ?? null, tabs: options.secondTab ? 2 : 1 },
            loadPage: options.loadPage ?? null,
            gpuDuringOps: gpuSamples,
            durationMs: Date.now() - started,
            invalid,
            opsByKind: result.sent.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.op.kind]: (acc[s.op.kind] ?? 0) + 1 }), {}),
            targetsMissed: result.sent.filter((s) => s.target === null).length,
            suspects: rows.filter((r) => r.analysis.suspect).map((r) => r.checkpoint),
            rows,
            envBefore,
            envAfter: { front: await ensureFrontAt60(windowId), env: await recordEnvironment(windowId) },
        };
        writeJson(join(options.outDir, 'hunt.json'), summary);
        return summary;
    } finally {
        cliclick(`m:${cliclickPoint(parking)}`);
        for (const id of loadWindows) await closeWindow(id);
        await closeWindow(windowId);
    }
}
