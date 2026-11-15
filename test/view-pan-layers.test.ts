// 表示位置を、外の層 (移動だけ) と図の層 (残りの端数の移動と倍率) の 2 段の transform に分ける計算を確かめる。
// 期待は要件から導く: 外の移動は画面の画素の格子 (1 / devicePixelRatio の刻み) に丸めた所に乗り、図の層の移動は刻みの半分以内の端数で、
// 2 段を合わせた移動は Math.fround(元の移動) と一致し (Safari が 1 段の transform で描いていた位置)、倍率は図の層だけが持つ。
// ブラウザは translate の px を 32 ビットの浮動小数で持って 2 段を足すので、合わせた移動は書いた文字列の数ではなく、
// それぞれを 32 ビットにした値で確かめる (1/1.5 などの刻みの点は 32 ビットで割り切れない)。
// 画面の画素の大きさが正の有限の数でなければ 1 とみなす
import { describe, expect, it } from 'vitest';
import { layerTransforms } from '../src/view/view';

// transform の文字列の中の数 (JS の数の文字列の形。指数の形も読む)
const NUMBER = String.raw`(-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)`;
const PAN_FORM = new RegExp(String.raw`^translate\(${NUMBER}px, ${NUMBER}px\)$`);
const CANVAS_FORM = new RegExp(String.raw`^translate\(${NUMBER}px, ${NUMBER}px\) scale\(${NUMBER}\)$`);

interface Layers {
    pan: { x: number; y: number };
    canvas: { x: number; y: number; k: number };
}

// 2 つの文字列を数に戻す。形が違えば (外の層に scale がある、NaN が入るなど) 失敗させる
function parse({ pan, canvas }: { pan: string; canvas: string }): Layers {
    const panMatch = PAN_FORM.exec(pan);
    const canvasMatch = CANVAS_FORM.exec(canvas);
    if (!panMatch) throw new Error(`外の層の transform の形が違う: ${pan}`);
    if (!canvasMatch) throw new Error(`図の層の transform の形が違う: ${canvas}`);
    return {
        pan: { x: Number(panMatch[1]), y: Number(panMatch[2]) },
        canvas: { x: Number(canvasMatch[1]), y: Number(canvasMatch[2]), k: Number(canvasMatch[3]) },
    };
}

// ブラウザが translate の px として持つ値 (32 ビットの浮動小数)
const held = (value: number): number => Math.fround(value);

// ブラウザが 2 段の移動を持って合わせた値。足し算を 32 ビットでしても 64 ビットでしても同じ値か確かめ、その値を返す
function heldSum(pan: number, rest: number, label: string): number {
    const sum = held(pan) + held(rest);
    expect(held(sum), `${label}: 32 ビットで足した値と 64 ビットで足した値`).toBe(sum);
    return sum;
}

// 外の移動 pan が、drawn (Math.fround(元の移動)) にいちばん近い 1 / ratio の刻みの点を 32 ビットにした値か。
// 2 点のちょうど中間なら、どちらの隣でもよい。drawn * ratio は、ここで使う ratio (有効な桁が 3 ビットまで) では 64 ビットで割り切れる
function nearestGridIndex(pan: number, drawn: number, ratio: number): number | null {
    const scaled = drawn * ratio;
    return [Math.floor(scaled), Math.ceil(scaled)].find((n) => Math.abs(scaled - n) <= 0.5 && held(n / ratio) === pan) ?? null;
}

// 要件の性質をまとめて確かめる
function expectSplit(transform: { x: number; y: number; k: number }, ratio: number): Layers {
    const layers = parse(layerTransforms(transform, ratio));
    for (const axis of ['x', 'y'] as const) {
        const pan = layers.pan[axis];
        const rest = layers.canvas[axis];
        const drawn = Math.fround(transform[axis]);
        // 書いた数は 32 ビットでそのまま表せる (ブラウザが持つ値は、書いた値と同じ)
        expect(held(pan), `${axis}: 外の移動 ${pan} が 32 ビットで表せる`).toBe(pan);
        expect(held(rest), `${axis}: 図の層の移動 ${rest} が 32 ビットで表せる`).toBe(rest);
        const n = nearestGridIndex(pan, drawn, ratio);
        expect(n, `${axis}: 外の移動 ${pan} が 1/${ratio} の格子の、${drawn} にいちばん近い点`).not.toBeNull();
        // 端数の上限は、刻みの点を 32 ビットにした丸めの分 (点の大きさの 2^-24 まで) だけ超えうる
        const slack = 1e-12 + Math.abs(pan) * 2 ** -24;
        expect(Math.abs(rest), `${axis}: 図の層の移動 ${rest} が刻みの半分以内`).toBeLessThanOrEqual(0.5 / ratio + slack);
        expect(pan + rest, `${axis}: 書いた 2 段の数の和が Math.fround(${transform[axis]})`).toBe(drawn);
        expect(heldSum(pan, rest, axis), `${axis}: ブラウザが 32 ビットで持った 2 段の和が Math.fround(${transform[axis]})`).toBe(drawn);
    }
    expect(layers.canvas.k).toBe(transform.k);
    return layers;
}

const RATIOS = [1, 1.5, 2, 3];

describe('外の層と図の層への表示位置の分け方', () => {
    it('外の層は移動だけを持ち、図の層は移動と倍率を持つ', () => {
        const { pan, canvas } = layerTransforms({ x: 12.3, y: -4.6, k: 0.75 }, 2);
        expect(pan).toMatch(PAN_FORM);
        expect(pan).not.toContain('scale');
        expect(canvas).toMatch(CANVAS_FORM);
    });

    it('初めの表示位置 (移動 0、倍率 1) は、どちらの層も移動 0 で、倍率 1 は図の層にある', () => {
        for (const ratio of RATIOS) {
            const layers = expectSplit({ x: 0, y: 0, k: 1 }, ratio);
            expect(layers).toEqual({ pan: { x: 0, y: 0 }, canvas: { x: 0, y: 0, k: 1 } });
        }
    });

    it('整数の移動は、外の層だけが持ち、図の層の移動は 0', () => {
        for (const ratio of RATIOS) {
            const layers = expectSplit({ x: 120, y: -48, k: 1 }, ratio);
            expect(layers.pan).toEqual({ x: 120, y: -48 });
            expect(layers.canvas.x).toBe(0);
            expect(layers.canvas.y).toBe(0);
        }
    });

    const CASES: Array<[string, { x: number; y: number; k: number }]> = [
        ['端数のある座標', { x: 10.3, y: -4.7, k: 1 }],
        ['負の座標', { x: -123.4, y: -0.26, k: 1 }],
        ['刻みより小さい座標', { x: 0.2, y: -0.1, k: 1 }],
        ['k が 1 以外 (全体の倍率のあたり)', { x: 341.27, y: 18.61, k: 0.077 }],
        ['k が 1 以外 (拡大)', { x: -812.9, y: 77.05, k: 1.6 }],
        ['k が上限', { x: 5.55, y: 6.66, k: 8 }],
        ['大きな座標', { x: 1e7 + 0.3, y: -5e8 - 0.7, k: 0.15 }],
        ['Math.fround で値が変わる座標', { x: 556.123456789, y: -0.1, k: 0.3 }],
    ];

    it.each(CASES)('%s: 画面の画素の大きさ 1、1.5、2、3 のどれでも、外は格子に乗り、端数は刻みの半分以内、合わせると Math.fround の位置', (_, transform) => {
        for (const ratio of RATIOS) expectSplit(transform, ratio);
    });

    it('x と y は別々に格子に丸める', () => {
        const layers = expectSplit({ x: 10.3, y: -4.8, k: 1 }, 2);
        // 10.3 に近い 0.5 刻みは 10.5、-4.8 に近いのは -5
        expect(layers.pan).toEqual({ x: 10.5, y: -5 });
    });

    it('.5 の端数 (格子の 2 点のちょうど中間) は、どちらの隣に丸めても、図の層の移動は刻みのちょうど半分', () => {
        const ties: Array<[number, number]> = [
            [0.5, 1],
            [-0.5, 1],
            [1.5, 1],
            [-2.5, 1],
            [0.25, 2],
            [-0.75, 2],
            [1, 1.5],
            [0.5, 3],
        ];
        for (const [value, ratio] of ties) {
            const layers = expectSplit({ x: value, y: value, k: 1 }, ratio);
            // 選んだ隣の点は、元の移動から刻みのちょうど半分。図の層の移動はその点 (32 ビットにした値) からの差
            const n = nearestGridIndex(layers.pan.x, Math.fround(value), ratio);
            expect(n, `${value} (1/${ratio} の刻み)`).not.toBeNull();
            expect(Math.abs(Math.fround(value) * ratio - (n ?? Number.NaN)), `${value} (1/${ratio} の刻み)`).toBe(0.5);
            expect(layers.canvas.x, `${value} (1/${ratio} の刻み)`).toBe(Math.fround(value) - held((n ?? Number.NaN) / ratio));
        }
    });

    it('Math.fround で値が変わる座標は、合わせた移動が元の値ではなく Math.fround の値になる (差は 556px のあたりで 3e-5px 以下)', () => {
        const x = 556.123456789;
        const layers = expectSplit({ x, y: 0.1, k: 1 }, 2);
        const drawn = layers.pan.x + layers.canvas.x;
        expect(drawn).toBe(Math.fround(x));
        expect(drawn).not.toBe(x);
        expect(Math.abs(drawn - x)).toBeLessThanOrEqual(3e-5);
        expect(layers.pan.y + layers.canvas.y).toBe(Math.fround(0.1));
    });

    it('刻みの点が 32 ビットで割り切れない画面の画素の大きさ (1.5、3) でも、ブラウザが 32 ビットで持った 2 段の和は Math.fround(元の移動) (レビューの B-04)', () => {
        const cases: Array<[number, number]> = [
            [-260.37, 1.5],
            [-1200.21, 1.5],
            [-260.37, 3],
            [-1200.21, 3],
            [123.456, 3],
            [556.16, 1.25],
        ];
        for (const [value, ratio] of cases) {
            const layers = parse(layerTransforms({ x: value, y: value, k: 1 }, ratio));
            expect(heldSum(layers.pan.x, layers.canvas.x, `${value} (1/${ratio} の刻み)`), `${value} (1/${ratio} の刻み)`).toBe(Math.fround(value));
            expectSplit({ x: value, y: value, k: 1 }, ratio);
        }
    });

    it('32 ビットの浮動小数で表せない大きな整数の座標は、Math.fround の値 (隣の表せる値) に描く', () => {
        // 2^24 + 1 は 32 ビットの浮動小数では 2^24 になる
        const layers = expectSplit({ x: 16777217, y: -16777217, k: 1 }, 2);
        expect(layers.pan).toEqual({ x: 16777216, y: -16777216 });
        expect(layers.canvas.x).toBe(0);
    });

    it('倍率は移動の分け方に効かず、図の層の scale にそのまま入る', () => {
        const base = parse(layerTransforms({ x: 33.3, y: -7.9, k: 1 }, 1.5));
        for (const k of [0.05, 0.077, 0.15, 0.3, 0.87, 1.5, 8]) {
            const layers = parse(layerTransforms({ x: 33.3, y: -7.9, k }, 1.5));
            expect(layers.pan).toEqual(base.pan);
            expect({ x: layers.canvas.x, y: layers.canvas.y }).toEqual({ x: base.canvas.x, y: base.canvas.y });
            expect(layers.canvas.k).toBe(k);
        }
    });

    it.each([0, -0, -1, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
        '画面の画素の大きさが正の有限の数でない (%s) ときは 1 とみなし、外の移動を整数の px に丸める',
        (ratio) => {
            const transform = { x: 10.3, y: -4.6, k: 0.5 };
            expect(layerTransforms(transform, ratio)).toEqual(layerTransforms(transform, 1));
            const layers = expectSplit(transform, 1);
            expect(layers.pan).toEqual({ x: 10, y: -5 });
        },
    );

    it('画面の画素の大きさが格子を決める (同じ座標でも、刻みが細かいほど外の移動が元の位置に近い)', () => {
        const x = 10.3;
        const pans = [1, 2, 3].map((ratio) => parse(layerTransforms({ x, y: 0, k: 1 }, ratio)).pan.x);
        // 1 の刻みでは 10、0.5 の刻みでは 10.5、1/3 の刻みでは 31/3 (10.333…) を 32 ビットにした値
        expect(pans[0]).toBe(10);
        expect(pans[1]).toBe(10.5);
        expect(pans[2]).toBe(held(31 / 3));
    });

    it('乱数で選んだ多くの座標と倍率でも、4 つの性質が成り立つ', () => {
        // 決まった種の乱数 (mulberry32)。毎回同じ値を使う
        let seed = 0x5eed1234;
        const random = (): number => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const magnitudes = [1, 100, 1e4, 1e6, 1e8];
        // ブラウザの拡大などで出る、有効な桁の多い画面の画素の大きさ。格子の点の判定は 64 ビットの丸めが入るので見ず、2 段の数が 32 ビットで表せて和が合うことを見る
        const otherRatios = [0.5, 0.9, 1.1, 1.75, 1.7999999523162842, 2.625];
        for (let index = 0; index < 2000; index += 1) {
            const magnitude = magnitudes[index % magnitudes.length] ?? 1;
            const transform = { x: (random() * 2 - 1) * magnitude, y: (random() * 2 - 1) * magnitude, k: 0.05 + random() * 7.95 };
            for (const ratio of [...RATIOS, 1.25, 2.5]) expectSplit(transform, ratio);
            for (const ratio of otherRatios) {
                const layers = parse(layerTransforms(transform, ratio));
                for (const axis of ['x', 'y'] as const) {
                    expect(held(layers.pan[axis]), `${axis}: 1/${ratio} の刻みの外の移動`).toBe(layers.pan[axis]);
                    expect(held(layers.canvas[axis]), `${axis}: 1/${ratio} の刻みの図の層の移動`).toBe(layers.canvas[axis]);
                    expect(heldSum(layers.pan[axis], layers.canvas[axis], axis), `${axis}: 1/${ratio} の刻み`).toBe(Math.fround(transform[axis]));
                }
            }
        }
    });
});
