// 測る頁に埋める計測の関数 (ブラウザの中で動く)。頁を作る部品が JavaScript に変えて <script type="module"> で埋める。
// 道具は do JavaScript で window.__mdagProbe.run(key, 名前, 引数) を呼び、終わった結果を take(key) で取りに行く (do JavaScript は Promise を待てないため)。
// パンとズームはページの中の合成のイベント (d3-zoom が受ける mousedown / mousemove / mouseup と wheel) で送る。本物の OS の入力は cliclick の部品が送る。
// この頁は markdag の公開の API (mountStandalone が window.markdagStandalone に置く view) だけを読み、図の中の要素の作りには頼らない。
export {};

interface FrameStats {
    frames: number;
    durationMs: number;
    fps: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
    // 33ms (2 フレーム分) を超えた間隔の数
    over33: number;
    intervals: number[];
}

interface Transform {
    x: number;
    y: number;
    k: number;
}

interface PanOptions {
    // 押す所 (ページの CSS px)
    x: number;
    y: number;
    // 1 フレームごとに動かす量 (CSS px)
    stepX: number;
    stepY: number;
    frames: number;
    // このフレーム数ごとに向きを変える (省くと変えない)
    turnEvery?: number;
}

interface ZoomOptions {
    x: number;
    y: number;
    // 1 フレームごとに送るホイールの deltaY (deltaMode 0)。正で引く、負で寄せる
    deltaY: number;
    frames: number;
    turnEvery?: number;
}

type Result = { state: 'pending' } | { state: 'done'; value: unknown } | { state: 'error'; message: string };

interface StandaloneView {
    getTransform(): Transform;
}

const round = (value: number): number => Math.round(value * 100) / 100;

const nextFrame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));

function summarize(intervals: number[]): FrameStats {
    const sorted = [...intervals].sort((a, b) => a - b);
    const total = intervals.reduce((sum, value) => sum + value, 0);
    const middle = sorted.length >> 1;
    const median = sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
    return {
        frames: intervals.length,
        durationMs: round(total),
        fps: total > 0 ? round((intervals.length * 1000) / total) : 0,
        medianMs: round(median),
        p95Ms: round(p95),
        maxMs: round(sorted[sorted.length - 1] ?? 0),
        over33: intervals.filter((value) => value > 33.4).length,
        intervals: intervals.map(round),
    };
}

function view(): StandaloneView | null {
    const diagram = (window as unknown as { markdagStandalone?: { view?: StandaloneView } }).markdagStandalone;
    return diagram?.view ?? null;
}

function transform(): Transform | null {
    const current = view()?.getTransform();
    return current ? { x: current.x, y: current.y, k: current.k } : null;
}

function viewport(): HTMLElement {
    const element = document.querySelector<HTMLElement>('.mdag-viewport');
    if (!element) throw new Error('図のビューポート (.mdag-viewport) がありません');
    return element;
}

// その点にある図の中の要素 (なければビューポート)。本物の押下と同じ相手にイベントを送るため
function targetAt(x: number, y: number): Element {
    const root = viewport();
    const hit = document.elementFromPoint(x, y);
    return hit && root.contains(hit) ? hit : root;
}

function mouse(type: string, x: number, y: number, buttons: number): MouseEvent {
    return new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons });
}

// 本物の押下と離したとき (isTrusted の mousedown / mouseup) から 300ms の間に始まったフレームのうち、いちばん長い間隔
interface InputFrame {
    type: string;
    // 記録の始めからの ms
    at: number;
    maxIntervalMs: number;
}

// ms の間、rAF の間隔を記録する。watchInput なら本物の押下と離したときの直後のフレームも出す
async function recordFrames(ms: number, watchInput = false): Promise<FrameStats & { inputs?: InputFrame[] }> {
    const intervals: number[] = [];
    const ends: number[] = [];
    const inputs: Array<{ type: string; time: number }> = [];
    const listener = (event: MouseEvent): void => {
        if (event.isTrusted) inputs.push({ type: event.type, time: event.timeStamp });
    };
    if (watchInput) {
        window.addEventListener('mousedown', listener, true);
        window.addEventListener('mouseup', listener, true);
    }
    let last = await nextFrame();
    const begin = last;
    const end = last + ms;
    for (;;) {
        const now = await nextFrame();
        intervals.push(now - last);
        ends.push(now);
        last = now;
        if (now >= end) break;
    }
    const stats = summarize(intervals);
    if (!watchInput) return stats;
    window.removeEventListener('mousedown', listener, true);
    window.removeEventListener('mouseup', listener, true);
    return {
        ...stats,
        inputs: inputs.map((input) => ({
            type: input.type,
            at: round(input.time - begin),
            maxIntervalMs: round(
                Math.max(
                    0,
                    ...intervals.filter((interval, i) => {
                        const start = (ends[i] ?? 0) - interval;
                        return start >= input.time && start < input.time + 300;
                    }),
                ),
            ),
        })),
    };
}

// 押して、1 フレームごとに動かし、離す。動かしている間の rAF の間隔を記録する
async function pan(options: PanOptions): Promise<{ stats: FrameStats; before: Transform | null; after: Transform | null; end: { x: number; y: number } }> {
    const before = transform();
    const start = targetAt(options.x, options.y);
    let x = options.x;
    let y = options.y;
    let direction = 1;
    start.dispatchEvent(mouse('mousedown', x, y, 1));
    const intervals: number[] = [];
    let last = await nextFrame();
    for (let frame = 0; frame < options.frames; frame += 1) {
        if (options.turnEvery && frame > 0 && frame % options.turnEvery === 0) direction = -direction;
        x += options.stepX * direction;
        y += options.stepY * direction;
        targetAt(Math.round(x), Math.round(y)).dispatchEvent(mouse('mousemove', Math.round(x), Math.round(y), 1));
        const now = await nextFrame();
        intervals.push(now - last);
        last = now;
    }
    targetAt(Math.round(x), Math.round(y)).dispatchEvent(mouse('mouseup', Math.round(x), Math.round(y), 0));
    await nextFrame();
    return { stats: summarize(intervals), before, after: transform(), end: { x: Math.round(x), y: Math.round(y) } };
}

// 1 フレームごとにホイールのイベントを送る。送っている間の rAF の間隔を記録する
async function zoom(options: ZoomOptions): Promise<{ stats: FrameStats; before: Transform | null; after: Transform | null }> {
    const before = transform();
    let direction = 1;
    const intervals: number[] = [];
    let last = await nextFrame();
    for (let frame = 0; frame < options.frames; frame += 1) {
        if (options.turnEvery && frame > 0 && frame % options.turnEvery === 0) direction = -direction;
        targetAt(options.x, options.y).dispatchEvent(
            new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, view: window, clientX: options.x, clientY: options.y, deltaY: options.deltaY * direction, deltaMode: 0 }),
        );
        const now = await nextFrame();
        intervals.push(now - last);
        last = now;
    }
    await nextFrame();
    return { stats: summarize(intervals), before, after: transform() };
}

async function settle(frames: number): Promise<number> {
    const start = performance.now();
    for (let i = 0; i < frames; i += 1) await nextFrame();
    return round(performance.now() - start);
}

function ready(): boolean {
    if (document.fonts.status !== 'loaded') return false;
    if (document.documentElement.dataset.probePage === 'blank') return true;
    return view() !== null && document.querySelector('.mdag-node') !== null;
}

function info(): Record<string, unknown> {
    return {
        url: location.href,
        innerWidth,
        innerHeight,
        outerWidth,
        outerHeight,
        screenX,
        screenY,
        devicePixelRatio,
        page: document.documentElement.dataset.probePage ?? null,
        marks: document.querySelectorAll('[data-probe-mark]').length,
        nodes: document.querySelectorAll('.mdag-node').length,
        transform: transform(),
    };
}

// 本物の入力 (isTrusted) の記録。cliclick で送った入力が頁に届いたか、どの要素が受けたかを、あとから確かめるため。
// mousedown と mouseup は 1 件ずつ、mousemove は数と最後の点だけを残す
interface InputRecord {
    type: string;
    at: number;
    x: number;
    y: number;
    button: number;
    buttons: number;
    // 受けた要素 (タグと class の先頭) と、それが図のビューポートの中か
    target: string;
    inViewport: boolean;
    // その時点の transform (mousedown と mouseup だけ)
    transform: Transform | null;
}

let inputs: InputRecord[] = [];
let moves = { count: 0, last: null as { x: number; y: number; at: number } | null };

function describeTarget(target: EventTarget | null): { target: string; inViewport: boolean } {
    if (!(target instanceof Element)) return { target: String(target), inViewport: false };
    const name = `${target.tagName.toLowerCase()}${typeof target.className === 'string' && target.className ? `.${target.className.split(/\s+/)[0]}` : ''}`;
    return { target: name, inViewport: target.closest('.mdag-viewport') !== null };
}

for (const type of ['mousedown', 'mouseup', 'mousemove']) {
    window.addEventListener(
        type,
        (event) => {
            if (!event.isTrusted || !(event instanceof MouseEvent)) return;
            if (type === 'mousemove') {
                moves = { count: moves.count + 1, last: { x: event.clientX, y: event.clientY, at: round(event.timeStamp) } };
                return;
            }
            inputs.push({
                type,
                at: round(event.timeStamp),
                x: event.clientX,
                y: event.clientY,
                button: event.button,
                buttons: event.buttons,
                ...describeTarget(event.target),
                transform: transform(),
            });
        },
        true,
    );
}

// ここまでの本物の入力の記録を返して空にする
function takeInputs(): { inputs: InputRecord[]; moves: typeof moves } {
    const taken = { inputs, moves };
    inputs = [];
    moves = { count: 0, last: null };
    return taken;
}

const methods: Record<string, (...args: never[]) => unknown> = { recordFrames, pan, zoom, settle, info, transform };
const results = new Map<string, Result>();

const probe = {
    ready,
    info,
    transform,
    takeInputs,
    run(key: string, method: string, args: unknown[]): void {
        const target = methods[method];
        if (!target) {
            results.set(key, { state: 'error', message: `知らない関数です: ${method}` });
            return;
        }
        results.set(key, { state: 'pending' });
        Promise.resolve()
            .then(() => (target as (...values: unknown[]) => unknown)(...args))
            .then(
                (value) => results.set(key, { state: 'done', value }),
                (error: unknown) => results.set(key, { state: 'error', message: error instanceof Error ? error.message : String(error) }),
            );
    },
    // 終わった結果は 1 度だけ返して消す。まだなら pending、知らない key なら null
    take(key: string): Result | null {
        const result = results.get(key) ?? null;
        if (result && result.state !== 'pending') results.delete(key);
        return result;
    },
};

(window as unknown as { __mdagProbe: typeof probe }).__mdagProbe = probe;
