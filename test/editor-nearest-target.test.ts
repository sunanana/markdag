// 矢印キーで、押した向きの見た目にいちばん近いノードを選ぶ計算 (DOM を使わない) を確かめる。
// 枝を開くこと、行き先がないときの反応、見える所まで動かすことは編集の層の受け持ちなので、ここでは扱わない。
// 部品の形 (このテストが確かめる約束):
//     nearestTarget(key, from, scene, trail): { to, trail }
//         scene.boxes は見えているノードの箱、scene.lines は見えている線 (ツリーの線と relations の線)、
//         scene.directions は選んだノードの外側 (outer) と内側 (inner) の向き、scene.frames は親を含まない枠。
//         trail は来た道で、終わりがいちばん新しい。{ from, key } は「from から key で動いた」
//     選ぶ順:
//         1. 押した側の辺より先 (2px までの重なりは許す) にあり、中心も押した向きにあるものを候補にする
//         2. 手前に別の候補があるものを外す
//         3. ほぼ真横のもの (横のずれがすき間の 2 倍と、50px (← →) か 80px (↑ ↓) の両方を超える) を外す。線の先は外さない
//         4. 近さ = (すき間 + 横のずれ × 2) × 重み (正面と線の先は 1、斜めは 1.5、ほぼ真横は 3)
//         5. いちばん小さい近さの 1.1 倍 + 2px までから、線の先、中心のずれが小さい、上 (左) の順で決める
// コメントの数の読み方: 「すき間 40、横のずれ 10、近さ (40 + 20) × 1.5 = 90」。すき間は進む向き、横のずれは直角の向きの、箱と箱のあいだ。
// 境目のテストは、境目の両側で 1 つの箱の 1 つの数だけを変える
import { describe, expect, it } from 'vitest';
import type { Direction, Rect } from '../src/core';
import { nearestTarget, type ArrowKey, type ArrowScene, type ArrowStep } from '../src/editor/navigation';

const ARROWS: readonly ArrowKey[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

const OPPOSITE: Record<ArrowKey, ArrowKey> = {
    ArrowLeft: 'ArrowRight',
    ArrowRight: 'ArrowLeft',
    ArrowUp: 'ArrowDown',
    ArrowDown: 'ArrowUp',
};

const box = (x: number, y: number, width = 100, height = 40): Rect => Object.freeze({ x, y, width, height });

type Line = readonly [source: string, target: string];
type Step = readonly [from: string, key: ArrowKey];

// ノードを名前で書いた図。名前が boxes にないノードは、見えていないノード
interface Shape {
    boxes: Readonly<Record<string, Rect>>;
    lines?: readonly Line[];
    outer?: Direction;
    inner?: Direction;
    frames?: ReadonlyArray<{ roots: readonly string[]; direction: Direction }>;
}

interface Moved {
    to: string | null;
    trail: Step[];
}

// 部品が入力を書き換えないよう、来た道は凍らせて渡す。
// 答えは箱と線の並び順によらないはずなので、並びを逆にしても同じになることを毎回確かめる (枠は、内側の枠が先という約束なので逆にしない)
function press(shape: Shape, key: ArrowKey, from = '自分', trail: readonly Step[] = []): Moved {
    const names: string[] = [];
    const id = (name: string): number => {
        if (!names.includes(name)) names.push(name);
        return names.indexOf(name) + 1;
    };
    const nameOf = (target: number): string => names[target - 1] ?? `?${target}`;
    const boxes = Object.entries(shape.boxes).map(([name, rect]) => [id(name), rect] as const);
    const lines = (shape.lines ?? []).map(([source, target]) => Object.freeze({ source: id(source), target: id(target) }));
    const frames = (shape.frames ?? []).map((frame) => Object.freeze({ roots: Object.freeze(frame.roots.map(id)), direction: frame.direction }));
    const steps: readonly ArrowStep[] = Object.freeze(trail.map(([name, stepKey]) => Object.freeze({ from: id(name), key: stepKey })));
    const start = id(from);
    const run = (order: <T>(items: readonly T[]) => T[]): Moved => {
        const scene: ArrowScene = {
            boxes: new Map(order(boxes)),
            lines: Object.freeze(order(lines)),
            directions: Object.freeze({ outer: shape.outer ?? 'LR', inner: shape.inner ?? 'LR' }),
            frames: Object.freeze(frames),
        };
        const result = nearestTarget(key, start, scene, steps);
        return {
            to: result.to === null ? null : nameOf(result.to),
            trail: result.trail.map((step) => [nameOf(step.from), step.key] as const),
        };
    };
    const result = run((items) => [...items]);
    expect(run((items) => [...items].reverse())).toEqual(result);
    return result;
}

const go = (shape: Shape, key: ArrowKey, from?: string): string | null => press(shape, key, from).to;

function keysOf(shape: Shape, from?: string): Record<ArrowKey, string | null> {
    return Object.fromEntries(ARROWS.map((key) => [key, go(shape, key, from)])) as Record<ArrowKey, string | null>;
}

// 来た道を渡しながら続けて押す。答えは、着いたノードの並びと、終わりに残った道
function walk(shape: Shape, from: string, keys: readonly ArrowKey[]): { visited: Array<string | null>; trail: Step[] } {
    const visited: Array<string | null> = [];
    let current = from;
    let trail: Step[] = [];
    for (const key of keys) {
        const moved = press(shape, key, current, trail);
        visited.push(moved.to);
        current = moved.to ?? current;
        trail = moved.trail;
    }
    return { visited, trail };
}

// → で書いた図を、ほかのキーの向きへ回す。mirrored は進む向きと直角の向きにも裏返す。
// 線は「進むキーの出る線」を「さかのぼるキーの入る線」に読み替えて、どのキーでも線の先になるようにする
function turn(shape: Shape, key: ArrowKey, mirrored = false): Shape {
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const backward = key === 'ArrowLeft' || key === 'ArrowUp';
    const place = ({ x, y, width, height }: Rect): Rect => {
        const along = backward ? -(x + width) : x;
        const across = mirrored ? -(y + height) : y;
        return horizontal ? box(along, across, width, height) : box(across, along, height, width);
    };
    const direction: Direction = horizontal ? 'LR' : 'TB';
    return {
        boxes: Object.fromEntries(Object.entries(shape.boxes).map(([name, rect]) => [name, place(rect)])),
        lines: (shape.lines ?? []).map(([source, target]) => (backward ? ([target, source] as const) : ([source, target] as const))),
        outer: direction,
        inner: direction,
    };
}

// 選んだノード。右の辺は 100、下の辺は 40、中心は (50, 20)
const SELF = box(0, 0);

// ここから下の図は、どれも → を押す向きで書いてある

// すき間は x - 100、横のずれは y - 40 (y が 40 以上のとき)
const single = (rect: Rect, linked = false): Shape => ({
    boxes: { 自分: SELF, 相手: rect },
    lines: linked ? [['自分', '相手']] : [],
});

// 幅 2 のノードから、左の辺がそろったノードへ。すき間 -2 (辺の条件は満たす)、横のずれ 10。自分の中心は x = 1
const narrow = (width: number): Shape => ({ boxes: { 自分: box(0, 0, 2, 40), 相手: box(0, 50, width, 40) } });

// 手前: すき間 40、横のずれ 10、近さ (40 + 20) × 1.5 = 90
// 奥 (線の先): 横のずれ 22、近さはすき間 42 で 86、43 で 87。手前に何もないとみなせば、どちらでも奥が選ばれる
const behindByGap = (gap: number): Shape => ({
    boxes: { 自分: SELF, 手前: box(140, 50, 100, 10), 奥: box(100 + gap, 62) },
    lines: [['自分', '奥']],
});

// 奥 (線の先): すき間 60、横のずれ 10、近さ 80 (90 までが同じ近さ)
// 手前: すき間 40、近さは横のずれ 12 で (40 + 24) × 1.5 = 96、13 で 99。手前に何もないとみなせば、どちらでも奥が選ばれる
const behindByOffset = (offset: number): Shape => ({
    boxes: { 自分: SELF, 手前: box(140, 40 + offset, 10, 40), 奥: box(160, 50, 100, 10) },
    lines: [['自分', '奥']],
});

// 奥 (線の先): すき間 60、下へ 10 ずれる、近さ 80
// 手前: すき間 40、上か下へ 10 ずれる、近さ (40 + 20) × 1.5 = 90
const behindOnSide = (side: 'above' | 'below'): Shape => ({
    boxes: { 自分: SELF, 手前: box(140, side === 'above' ? -50 : 50, 10, 40), 奥: box(160, 50, 100, 10) },
    lines: [['自分', '奥']],
});

// 奥 (線の先): すき間 105、下へ 1 ずれる、近さ 107
// 手前: すき間 100。y = -30 なら下の辺が 10 で正面 (近さ 100。112 までが同じ近さなので、外さなければ線の先の奥が選ばれる)、
// y = -41 なら下の辺が -1 で上へ 1 ずれる (近さ (100 + 2) × 1.5 = 153)
const behindFront = (y: number): Shape => ({
    boxes: { 自分: SELF, 手前: box(200, y), 奥: box(205, 41) },
    lines: [['自分', '奥']],
});

// 奥は中ほどの手前にだけ当たる (いちばん手前の横のずれ 14 は、奥の 10 + 2 を超える)。中ほどはいちばん手前に当たる (14 <= 12 + 2)
// いちばん手前: すき間 20、横のずれ 14、近さ (20 + 28) × 1.5 = 72 (81.2 までが同じ近さ)
// 奥 (線の先): すき間 60、横のずれ 10、近さ 80。中ほどを先に外してしまうと奥が選ばれる
const CHAINED: Shape = {
    boxes: { 自分: SELF, いちばん手前: box(120, 54, 10, 40), 中ほど: box(140, 52, 10, 40), 奥: box(160, 50, 100, 10) },
    lines: [['自分', '奥']],
};

// 真横: すき間 10、横のずれ 90。90 > 20 で、50 も 80 も超えるので手順 3 で外れる
// 奥: すき間 120、横のずれ 90。90 <= 240 なので手順 3 では残るが、真横が手前にある
const BEHIND_SIDEWAYS: Shape = { boxes: { 自分: SELF, 真横: box(110, 130), 奥: box(220, 130) } };

// 真横: すき間 10、横のずれ 90 (手順 3 で外れる)。線の先: すき間 40、横のずれ 90 (手順 3 では残る)
const LINKED_BEHIND_SIDEWAYS: Shape = {
    boxes: { 自分: SELF, 真横: box(110, 130, 20, 40), 線の先: box(140, 130) },
    lines: [['自分', '線の先']],
};

// 正面: すき間は引数、横のずれ 0、中心のずれ 0。斜め: 引数のすき間と横のずれ。
// 斜めの横のずれは 2 を超えるので、正面のものの手前にはならない
const frontOrSlant = (front: number, gap: number, offset: number, linked = false): Shape => ({
    boxes: { 自分: SELF, 正面: box(100 + front, 0), 斜め: box(100 + gap, 40 + offset) },
    lines: linked ? [['自分', '斜め']] : [],
});

// 正面: すき間 50、近さ 50 (57 までが同じ近さ)。中心は y = 80 で、中心のずれ 60
// 斜め: すき間 -2 (0 とみなす)、中心のずれは 40 未満。近さは横のずれ 9 で 18 × 3 = 54、10 で 20 × 3 = 60。
// すき間を負のまま使うと、横のずれ 10 でも (-2 + 20) × 3 = 54 になって、中心のずれが小さい斜めが選ばれる
const negativeGap = (offset: number): Shape => ({
    boxes: { 自分: SELF, 正面: box(150, 30, 100, 100), 斜め: box(98, 40 + offset, 10, 10) },
});

// 近い: 正面、近さはすき間のまま。線の先: 近さ すき間 + 横のずれ × 2。すき間の差は 2 以下なので、近いは手前にならない
const linkedTie = (near: number, gap: number, offset: number): Shape => ({
    boxes: { 自分: SELF, 近い: box(100 + near, 0), 線の先: box(100 + gap, 40 + offset) },
    lines: [['自分', '線の先']],
});

// どちらも正面で、すき間 100、近さ 100。まっすぐ: 中心は y = 10 で、ずれ 10。ずれた: 中心は y = 50 で、ずれ 30
const bothFront = (linked: boolean): Shape => ({
    boxes: { 自分: SELF, まっすぐ: box(200, 0, 100, 20), ずれた: box(200, 30) },
    lines: linked ? [['自分', 'ずれた']] : [],
});

// どちらも正面で、すき間 100、近さ 100。下: 中心は y = 42 で、ずれ 22。上: 中心のずれは引数
const centers = (upper: number): Shape => ({
    boxes: { 自分: SELF, 下: box(200, 22), 上: box(200, -upper) },
});

describe('手順 1: 候補を集める', () => {
    it('辺が 2px まで重なるノードは行き先になり、3px 重なると行き先にならない', () => {
        // すき間 98 - 100 = -2 と 97 - 100 = -3。どちらも正面で、中心は右にある
        expect(go(single(box(98, 0)), 'ArrowRight')).toBe('相手');
        expect(go(single(box(97, 0)), 'ArrowRight')).toBeNull();
    });

    it('辺の条件を満たしても、中心が押した向きになければ行き先にならない (中心が同じ所も)', () => {
        // 自分の中心は x = 1。相手の中心は、幅 2 なら 1 (同じ)、幅 4 なら 2
        expect(go(narrow(2), 'ArrowRight')).toBeNull();
        expect(go(narrow(4), 'ArrowRight')).toBe('相手');
    });

    it('真上と真下のノードは ↑ ↓ だけ、真左と真右のノードは ← → だけの行き先になる', () => {
        const cross: Shape = { boxes: { 自分: SELF, 左: box(-150, 0), 右: box(150, 0), 上: box(0, -90), 下: box(0, 90) } };
        expect(keysOf(cross)).toEqual({ ArrowLeft: '左', ArrowRight: '右', ArrowUp: '上', ArrowDown: '下' });
        expect(keysOf(single(box(0, 90)))).toEqual({ ArrowLeft: null, ArrowRight: null, ArrowUp: null, ArrowDown: '相手' });
        expect(keysOf(single(box(0, -90)))).toEqual({ ArrowLeft: null, ArrowRight: null, ArrowUp: '相手', ArrowDown: null });
        expect(keysOf(single(box(150, 0)))).toEqual({ ArrowLeft: null, ArrowRight: '相手', ArrowUp: null, ArrowDown: null });
        expect(keysOf(single(box(-150, 0)))).toEqual({ ArrowLeft: '相手', ArrowRight: null, ArrowUp: null, ArrowDown: null });
    });

    it('斜めのノードは、横のキーと縦のキーの両方の行き先になる', () => {
        // → はすき間 30、横のずれ 20。↓ はすき間 20、横のずれ 30
        expect(keysOf(single(box(130, 60)))).toEqual({ ArrowLeft: null, ArrowRight: '相手', ArrowUp: null, ArrowDown: '相手' });
    });
});

describe('手順 2: 手前に別のノードがあるものを外す', () => {
    it('すき間の差が 2px なら手前とみなさず、3px なら手前とみなす', () => {
        expect(go(behindByGap(42), 'ArrowRight')).toBe('奥');
        expect(go(behindByGap(43), 'ArrowRight')).toBe('手前');
    });

    it('横のずれが 2px 大きいだけなら手前とみなし、3px 大きければ手前とみなさない', () => {
        // 奥の横のずれは 10
        expect(go(behindByOffset(12), 'ArrowRight')).toBe('手前');
        expect(go(behindByOffset(13), 'ArrowRight')).toBe('奥');
    });

    it('同じ側にずれているものは手前とみなし、反対の側にずれているものは手前とみなさない', () => {
        expect(go(behindOnSide('below'), 'ArrowRight')).toBe('手前');
        expect(go(behindOnSide('above'), 'ArrowRight')).toBe('奥');
    });

    it('正面にあるものは、奥のノードがどちらの側にずれていても手前とみなす', () => {
        expect(go(behindFront(-30), 'ArrowRight')).toBe('手前');
        expect(go(behindFront(-41), 'ArrowRight')).toBe('奥');
    });

    it('手前に別のノードがあって外れるノードも、その奥のノードの手前とみなす', () => {
        expect(go(CHAINED, 'ArrowRight')).toBe('いちばん手前');
    });

    it('線の先のノードも、手前とみなす', () => {
        // 中ほども線の先にする。奥に当たるのは中ほどだけなので、線の先を手前に数えないと奥が選ばれる
        expect(go({ ...CHAINED, lines: [['自分', '中ほど'], ['自分', '奥']] }, 'ArrowRight')).toBe('いちばん手前');
    });

    it('手順 3 で外すノードも、手前とみなす (飛び越して奥へは動かず、行き先がなくなる)', () => {
        const { 自分, 奥 } = BEHIND_SIDEWAYS.boxes as Record<'自分' | '奥', Rect>;
        expect(go({ boxes: { 自分, 奥 } }, 'ArrowRight')).toBe('奥');
        expect(go(BEHIND_SIDEWAYS, 'ArrowRight')).toBeNull();
    });
});

describe('手順 3: ほぼ真横のものを外す', () => {
    it('横のずれがすき間のちょうど 2 倍なら残り、2 倍を超えると外れる', () => {
        // 横のずれ 90 (50 も 80 も超える)。すき間 45 の 2 倍は 90、44 の 2 倍は 88
        expect(go(single(box(145, 130)), 'ArrowRight')).toBe('相手');
        expect(go(single(box(144, 130)), 'ArrowRight')).toBeNull();
    });

    it('← → では、横のずれが 50px なら残り、51px で外れる', () => {
        // すき間 10 の 2 倍の 20 は、どちらも超えている
        expect(go(single(box(110, 90)), 'ArrowRight')).toBe('相手');
        expect(go(single(box(110, 91)), 'ArrowRight')).toBeNull();
        expect(go(single(box(-110, 90)), 'ArrowLeft')).toBe('相手');
        expect(go(single(box(-110, 91)), 'ArrowLeft')).toBeNull();
    });

    it('↑ ↓ では、横のずれが 80px なら残り、81px で外れる', () => {
        // すき間 10 の 2 倍の 20 は、どちらも超えている
        expect(go(single(box(180, 50)), 'ArrowDown')).toBe('相手');
        expect(go(single(box(181, 50)), 'ArrowDown')).toBeNull();
        expect(go(single(box(180, -50)), 'ArrowUp')).toBe('相手');
        expect(go(single(box(181, -50)), 'ArrowUp')).toBeNull();
    });

    it('線の先は、ほぼ真横でも外さない', () => {
        // すき間 10、横のずれ 51 と 500
        expect(go(single(box(110, 91), true), 'ArrowRight')).toBe('相手');
        expect(go(single(box(110, 540), true), 'ArrowRight')).toBe('相手');
    });
});

describe('手順 4: 近さを比べる', () => {
    it('斜めのものは 1.5 倍に数えて、正面のものと比べる', () => {
        // 正面 100。斜め (60 + 20) × 1.5 = 120 > 112。重みがなければ 80 で斜めが勝つ
        expect(go(frontOrSlant(100, 60, 10), 'ArrowRight')).toBe('正面');
        // 正面 100。斜め (30 + 20) × 1.5 = 75 で、同じ近さは 84.5 まで。重みが 2 なら 100 で並び、中心のずれで正面が勝つ
        expect(go(frontOrSlant(100, 30, 10), 'ArrowRight')).toBe('斜め');
        // 斜め (40 + 20) × 1.5 = 90 で、同じ近さは 101 まで
        expect(go(frontOrSlant(101, 40, 10), 'ArrowRight')).toBe('正面');
        expect(go(frontOrSlant(102, 40, 10), 'ArrowRight')).toBe('斜め');
    });

    it('線の先は、斜めでも重み 1 で比べる', () => {
        // 正面 100。線の先 60 + 20 = 80 で、同じ近さは 90 まで。線がなければ 120
        expect(go(frontOrSlant(100, 60, 10, true), 'ArrowRight')).toBe('斜め');
    });

    it('横のずれがすき間のちょうど 2 倍なら 1.5 倍、2 倍を超えると 3 倍に数える', () => {
        // 正面 200。すき間 20 で (20 + 80) × 1.5 = 150。すき間 19 で (19 + 80) × 3 = 297
        expect(go(frontOrSlant(200, 20, 40), 'ArrowRight')).toBe('斜め');
        expect(go(frontOrSlant(200, 19, 40), 'ArrowRight')).toBe('正面');
        // 正面 340 は、297 と同じ近さとみなす 328.7 を超える
        expect(go(frontOrSlant(340, 19, 40), 'ArrowRight')).toBe('斜め');
    });

    it('線の先は、ほぼ真横でも重み 1 で比べる', () => {
        // 正面 200。線の先 19 + 80 = 99。線がなければ 297
        expect(go(frontOrSlant(200, 19, 40, true), 'ArrowRight')).toBe('斜め');
    });

    it('すき間が負のものは、すき間を 0 とみなして比べる', () => {
        expect(go(negativeGap(9), 'ArrowRight')).toBe('斜め');
        expect(go(negativeGap(10), 'ArrowRight')).toBe('正面');
    });
});

describe('手順 5: いちばん近いものを選ぶ', () => {
    it('いちばん小さい値の 1.1 倍 + 2px までは同じ近さとみなして、線の先を選ぶ', () => {
        // 近い 100 なので 112 まで。線の先は 100 + 12 = 112 と 101 + 12 = 113
        expect(go(linkedTie(100, 100, 6), 'ArrowRight')).toBe('線の先');
        expect(go(linkedTie(100, 101, 6), 'ArrowRight')).toBe('近い');
        // 近い 0 なので 2 まで。線の先は 0 + 2 = 2 と 1 + 2 = 3
        expect(go(linkedTie(0, 0, 1), 'ArrowRight')).toBe('線の先');
        expect(go(linkedTie(0, 1, 1), 'ArrowRight')).toBe('近い');
    });

    it('同じ近さなら、中心のずれが大きくても線の先を選ぶ。線がなければ中心のずれが小さいほうを選ぶ', () => {
        expect(go(bothFront(true), 'ArrowRight')).toBe('ずれた');
        expect(go(bothFront(false), 'ArrowRight')).toBe('まっすぐ');
    });

    it('線の先が 2 つあれば、その中で中心のずれが小さいほうを選ぶ', () => {
        // 自分の中心は y = 100。どれも正面で、近さ 100。中心のずれは、まっすぐ 0、上 40、下 30
        const boxes = { 自分: box(0, 0, 100, 200), まっすぐ: box(200, 90, 100, 20), 上: box(200, 50, 100, 20), 下: box(200, 120, 100, 20) };
        expect(go({ boxes, lines: [['自分', '上'], ['自分', '下']] }, 'ArrowRight')).toBe('下');
        expect(go({ boxes }, 'ArrowRight')).toBe('まっすぐ');
    });

    it('中心のずれの差が 2px までなら上にあるものを選び、3px なら中心のずれが小さいものを選ぶ', () => {
        // 下のずれは 22
        expect(go(centers(24), 'ArrowRight')).toBe('上');
        expect(go(centers(25), 'ArrowRight')).toBe('下');
    });

    it('中心のずれの 2px は、残ったものの中でいちばん小さいずれから測る', () => {
        // 自分の中心は y = 100。中心のずれは 24、22、20 で、上から順に並ぶ。20 + 2 までに入るのは 22 と 20
        const boxes = { 自分: box(0, 0, 100, 200), ずれ24: box(200, 75, 100, 2), ずれ22: box(200, 77, 100, 2), ずれ20: box(200, 79, 100, 2) };
        expect(go({ boxes }, 'ArrowRight')).toBe('ずれ22');
    });

    it('← → では上にあるもの、↑ ↓ では左にあるものを選ぶ', () => {
        // → : どちらもすき間 100、中心のずれ 30 (中心は y = -10 と 50)
        const right: Shape = { boxes: { 自分: SELF, 下: box(200, 30), 上: box(200, -30) } };
        expect(go(right, 'ArrowRight')).toBe('上');
        // ↓ : どちらもすき間 60、中心のずれ 60 (中心は x = -10 と 110)
        const down: Shape = { boxes: { 自分: SELF, 右: box(60, 100), 左: box(-60, 100) } };
        expect(go(down, 'ArrowDown')).toBe('左');
    });
});

describe('4 つのキーで同じ形を回したり裏返したりする', () => {
    const cases: ReadonlyArray<readonly [name: string, shape: Shape, expected: string | null]> = [
        ['辺が 2px 重なる', single(box(98, 0)), '相手'],
        ['辺が 3px 重なる', single(box(97, 0)), null],
        ['中心が同じ所にある', narrow(2), null],
        ['中心が先にある', narrow(4), '相手'],
        ['すき間の差が 2px', behindByGap(42), '奥'],
        ['すき間の差が 3px', behindByGap(43), '手前'],
        ['横のずれが 2px 大きい', behindByOffset(12), '手前'],
        ['横のずれが 3px 大きい', behindByOffset(13), '奥'],
        ['同じ側にずれる', behindOnSide('below'), '手前'],
        ['反対の側にずれる', behindOnSide('above'), '奥'],
        ['手前のものが正面にある', behindFront(-30), '手前'],
        ['手前のものが正面から外れる', behindFront(-41), '奥'],
        ['手前が 2 段に重なる', CHAINED, 'いちばん手前'],
        ['外れるノードの奥にある', BEHIND_SIDEWAYS, null],
        ['線の先の手前に別のノードがある', LINKED_BEHIND_SIDEWAYS, null],
        ['横のずれがすき間の 2 倍', single(box(145, 130)), '相手'],
        ['横のずれがすき間の 2 倍を超える', single(box(144, 130)), null],
        ['横のずれがすき間の 2 倍を超える線の先', single(box(144, 130), true), '相手'],
        ['正面と斜め (正面が近い)', frontOrSlant(100, 60, 10), '正面'],
        ['正面と斜め (斜めが近い)', frontOrSlant(100, 30, 10), '斜め'],
        ['正面と斜めの線の先', frontOrSlant(100, 60, 10, true), '斜め'],
        ['正面とほぼ真横 (重み 1.5)', frontOrSlant(200, 20, 40), '斜め'],
        ['正面とほぼ真横 (重み 3)', frontOrSlant(200, 19, 40), '正面'],
        ['負のすき間', negativeGap(10), '正面'],
        ['同じ近さの線の先', linkedTie(100, 100, 6), '線の先'],
        ['同じ近さを超える線の先', linkedTie(100, 101, 6), '近い'],
        ['中心のずれで決まる', bothFront(false), 'まっすぐ'],
    ];

    describe.each(ARROWS)('%s', (key) => {
        it.each(cases)('%s', (_name, shape, expected) => {
            expect(go(turn(shape, key), key)).toBe(expected);
            expect(go(turn(shape, key, true), key)).toBe(expected);
        });

        it('反対のキーでは、同じ図のどのノードへも動かない', () => {
            for (const [, shape] of cases) expect(go(turn(shape, key), OPPOSITE[key])).toBeNull();
        });

        it('横のずれの境目は、← → が 50px、↑ ↓ が 80px', () => {
            const limit = key === 'ArrowLeft' || key === 'ArrowRight' ? 50 : 80;
            // すき間 10。横のずれが境目ちょうどと、1px 超えたもの
            for (const mirrored of [false, true]) {
                expect(go(turn(single(box(110, 40 + limit)), key, mirrored), key)).toBe('相手');
                expect(go(turn(single(box(110, 41 + limit)), key, mirrored), key)).toBeNull();
            }
        });

        it('最後の決め手は、裏返しても上 (左) にあるほう', () => {
            // 上と下の中心のずれは 24 と 22。裏返すと、名前の「下」が上 (左) へ来る
            expect(go(turn(centers(24), key), key)).toBe('上');
            expect(go(turn(centers(24), key, true), key)).toBe('下');
            // 25 と 22 なら、裏返しても中心のずれが小さい「下」
            expect(go(turn(centers(25), key), key)).toBe('下');
            expect(go(turn(centers(25), key, true), key)).toBe('下');
        });
    });
});

describe('線の先', () => {
    // キーごとの、線の先でなければ手順 3 で外れる置き場所。すき間 10、横のずれは ← → で 60、↑ ↓ で 90
    const ASIDE: Record<ArrowKey, Rect> = {
        ArrowLeft: box(-110, 100),
        ArrowRight: box(110, 100),
        ArrowUp: box(190, -50),
        ArrowDown: box(190, 50),
    };

    // 「相手」が線の先になるキー
    const linkedKeys = (shape: Omit<Shape, 'boxes'>): ArrowKey[] =>
        ARROWS.filter((key) => go({ ...shape, boxes: { 自分: SELF, 相手: ASIDE[key] } }, key) === '相手');

    const OUT: readonly Line[] = [['自分', '相手']];
    const IN: readonly Line[] = [['相手', '自分']];

    it('線がなければ、どのキーでも線の先にならない', () => {
        expect(linkedKeys({})).toEqual([]);
        expect(linkedKeys({ outer: 'TB', inner: 'TB' })).toEqual([]);
    });

    it('左から右の図では、出る線の行き先が →、入る線の出発側が ← の線の先になる', () => {
        expect(linkedKeys({ outer: 'LR', inner: 'LR', lines: OUT })).toEqual(['ArrowRight']);
        expect(linkedKeys({ outer: 'LR', inner: 'LR', lines: IN })).toEqual(['ArrowLeft']);
    });

    it('上から下の図では、出る線の行き先が ↓、入る線の出発側が ↑ の線の先になる', () => {
        expect(linkedKeys({ outer: 'TB', inner: 'TB', lines: OUT })).toEqual(['ArrowDown']);
        expect(linkedKeys({ outer: 'TB', inner: 'TB', lines: IN })).toEqual(['ArrowUp']);
    });

    it('外側と内側の向きが違うノードでは、出る線は内側、入る線は外側の向きで決める', () => {
        expect(linkedKeys({ outer: 'LR', inner: 'TB', lines: OUT })).toEqual(['ArrowDown']);
        expect(linkedKeys({ outer: 'LR', inner: 'TB', lines: IN })).toEqual(['ArrowLeft']);
        expect(linkedKeys({ outer: 'TB', inner: 'LR', lines: OUT })).toEqual(['ArrowRight']);
        expect(linkedKeys({ outer: 'TB', inner: 'LR', lines: IN })).toEqual(['ArrowUp']);
    });

    it('親からの線と relations の線のどちらも数え、線の先が 2 つなら近いほうへ動く', () => {
        // ← 。親は上へ、出発側は下へ 60 ずれる。近さはすき間 10 で 130、すき間 40 で 160 (143 を超える)
        const lines: readonly Line[] = [['親', '自分'], ['出発側', '自分']];
        expect(go({ boxes: { 自分: SELF, 親: box(-110, -100), 出発側: box(-140, 100) }, lines }, 'ArrowLeft')).toBe('親');
        expect(go({ boxes: { 自分: SELF, 親: box(-140, -100), 出発側: box(-110, 100) }, lines }, 'ArrowLeft')).toBe('出発側');
    });

    it('ほかのノードどうしの線は数えない', () => {
        expect(linkedKeys({ lines: [['相手', 'ほか'], ['ほか', '相手']] })).toEqual([]);
        expect(linkedKeys({ lines: [['自分', 'ほか'], ['ほか', '自分']] })).toEqual([]);
    });

    it('自分へ戻る線は数えない', () => {
        const loop: readonly Line[] = [['自分', '自分']];
        expect(keysOf({ boxes: { 自分: SELF }, lines: loop })).toEqual({ ArrowLeft: null, ArrowRight: null, ArrowUp: null, ArrowDown: null });
        expect(linkedKeys({ lines: loop })).toEqual([]);
        expect(linkedKeys({ outer: 'LR', inner: 'TB', lines: loop, frames: [{ roots: ['自分', '相手'], direction: 'TB' }] })).toEqual([]);
        // 戻る線があっても、ほかの線の決め方は変わらない
        expect(linkedKeys({ lines: [...loop, ...OUT] })).toEqual(['ArrowRight']);
    });

    it('線の先でも、押した向きの候補でなければ行き先にならない', () => {
        // 線の行き先が、左にある、3px 重なる、真下にある
        expect(go(single(box(-150, 0), true), 'ArrowRight')).toBeNull();
        expect(go(single(box(97, 0), true), 'ArrowRight')).toBeNull();
        expect(go(single(box(0, 90), true), 'ArrowRight')).toBeNull();
    });

    it('線の行き先が見えていなければ、ないものとして選ぶ', () => {
        expect(go({ boxes: { 自分: SELF }, lines: [['自分', '見えない']] }, 'ArrowRight')).toBeNull();
        expect(go({ boxes: { 自分: SELF, 相手: box(150, 0) }, lines: [['自分', '見えない']] }, 'ArrowRight')).toBe('相手');
    });

    it('線の先でも、手前に別のノードがあれば外れる', () => {
        const { 自分, 線の先 } = LINKED_BEHIND_SIDEWAYS.boxes as Record<'自分' | '線の先', Rect>;
        expect(go({ ...LINKED_BEHIND_SIDEWAYS, boxes: { 自分, 線の先 } }, 'ArrowRight')).toBe('線の先');
        expect(go(LINKED_BEHIND_SIDEWAYS, 'ArrowRight')).toBeNull();
    });

    describe('親を含まない枠の根', () => {
        it('枠の根どうしの入る線は枠の向き、親から来る線は外の向きで決める', () => {
            const inTb: Omit<Shape, 'boxes'> = { outer: 'LR', inner: 'TB', lines: IN };
            expect(linkedKeys({ ...inTb, frames: [{ roots: ['自分', '相手'], direction: 'TB' }] })).toEqual(['ArrowUp']);
            expect(linkedKeys({ ...inTb, frames: [{ roots: ['自分', '兄弟'], direction: 'TB' }] })).toEqual(['ArrowLeft']);
            const inLr: Omit<Shape, 'boxes'> = { outer: 'TB', inner: 'LR', lines: IN };
            expect(linkedKeys({ ...inLr, frames: [{ roots: ['自分', '相手'], direction: 'LR' }] })).toEqual(['ArrowLeft']);
            expect(linkedKeys({ ...inLr, frames: [{ roots: ['自分', '兄弟'], direction: 'LR' }] })).toEqual(['ArrowUp']);
        });

        it('枠が違う根どうしの線と、枠の根から枠の外のノードへ入る線は、外の向きで決める', () => {
            const frames = [{ roots: ['自分', '兄弟'], direction: 'TB' }, { roots: ['相手', 'ほか'], direction: 'TB' }] as const;
            expect(linkedKeys({ outer: 'LR', inner: 'TB', lines: IN, frames })).toEqual(['ArrowLeft']);
            expect(linkedKeys({ outer: 'LR', inner: 'LR', lines: IN, frames: [{ roots: ['相手', '兄弟'], direction: 'TB' }] })).toEqual(['ArrowLeft']);
        });

        it('両端が、入れ子の枠のどちらの根でもあれば、内側の枠の向きで決める', () => {
            const outside = { roots: ['自分', '相手', '兄弟'], direction: 'TB' } as const;
            const inside = { roots: ['自分', '相手'], direction: 'LR' } as const;
            expect(linkedKeys({ outer: 'LR', inner: 'LR', lines: IN, frames: [inside, outside] })).toEqual(['ArrowLeft']);
            // 片方だけが内側の枠にあれば、両端のいる外側の枠の向き
            expect(linkedKeys({ outer: 'LR', inner: 'LR', lines: IN, frames: [{ ...inside, roots: ['自分', '兄弟'] }, outside] })).toEqual(['ArrowUp']);
        });

        it('左から右の図の上から下の枠では、枠の中の線を ↓ で進んで ↑ で戻る', () => {
            // となりどうしはすき間 10、横のずれ 90。線の先でなければ手順 3 で外れる
            const shape: Shape = {
                boxes: { 一: box(0, 0), 二: box(190, 50), 三: box(380, 100) },
                lines: [['一', '二'], ['二', '三']],
                outer: 'LR',
                inner: 'TB',
                frames: [{ roots: ['一', '二', '三'], direction: 'TB' }],
            };
            expect(walk(shape, '一', ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp'])).toEqual({ visited: ['二', '三', '二', '一'], trail: [] });
        });

        it('上から下の図の左から右の枠では、枠の中の線を → で進んで ← で戻る', () => {
            // となりどうしはすき間 10、横のずれ 60
            const shape: Shape = {
                boxes: { 一: box(0, 0), 二: box(110, 100), 三: box(220, 200) },
                lines: [['一', '二'], ['二', '三']],
                outer: 'TB',
                inner: 'LR',
                frames: [{ roots: ['一', '二', '三'], direction: 'LR' }],
            };
            expect(walk(shape, '一', ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft'])).toEqual({ visited: ['二', '三', '二', '一'], trail: [] });
        });

        it('枠の根が内側のグループで向きを戻していれば、入る線は枠か外の向き、出る線は内側の向きで決める', () => {
            const restored: Omit<Shape, 'boxes'> = { outer: 'LR', inner: 'LR' };
            const siblings = [{ roots: ['自分', '相手'], direction: 'TB' }] as const;
            const others = [{ roots: ['自分', '兄弟'], direction: 'TB' }] as const;
            expect(linkedKeys({ ...restored, lines: IN, frames: siblings })).toEqual(['ArrowUp']);
            expect(linkedKeys({ ...restored, lines: IN, frames: others })).toEqual(['ArrowLeft']);
            expect(linkedKeys({ ...restored, lines: OUT, frames: others })).toEqual(['ArrowRight']);
            expect(linkedKeys({ ...restored, lines: OUT, frames: siblings })).toEqual(['ArrowRight']);
        });

        it('向きを戻している枠の根どうしでも、↓ で進んだあとの ↑ は来たノードへ戻る', () => {
            // 下から ↑ : となり (正面) は近さ 50。上はすき間 50、横のずれ 20 で、線の先なら近さ 90。段は同じ
            const shape: Shape = {
                boxes: { 上: box(0, 0), となり: box(120, 0), 下: box(120, 90) },
                lines: [['上', '下']],
                outer: 'LR',
                inner: 'LR',
                frames: [{ roots: ['上', 'となり', '下'], direction: 'TB' }],
            };
            expect(walk(shape, '上', ['ArrowDown', 'ArrowUp'])).toEqual({ visited: ['下', '上'], trail: [] });
            // 枠がなければ、入る線は ← の線なので戻らない
            expect(walk({ ...shape, frames: [] }, '上', ['ArrowDown', 'ArrowUp']).visited).toEqual(['下', 'となり']);
        });
    });
});

describe('来たノードへ戻る', () => {
    // → で書いた図。来たノードは、すき間 40、下へ 20 ずれる。線の先なので近さ 80。
    // 近い: 正面で、近さはすき間のまま。同じ近さは 1.1 倍 + 2 までなので、来た道がなければ近いへ動く
    const returning = (near = 40, linked = true): Shape => ({
        boxes: { 自分: SELF, 近い: box(100 + near, 0), 来た: box(140, 60) },
        lines: linked ? [['自分', '来た']] : [],
    });

    // 近い: 上へ 5 ずれ、すき間 10、近さ (10 + 10) × 1.5 = 30。来たノードと反対の側なので手前にならない
    const columns = (nearWidth: number, cameX: number, cameWidth: number): Shape => ({
        boxes: { 自分: SELF, 近い: box(110, -45, nearWidth, 40), 来た: box(cameX, 60, cameWidth, 40) },
        lines: [['自分', '来た']],
    });

    // 来たノードから、key の反対のキーで来たあとに key を押す
    const comeBack = (shape: Shape, key: ArrowKey): Moved => press(turn(shape, key), key, '自分', [['来た', OPPOSITE[key]]]);

    const back = (): Moved => ({ to: '来た', trail: [] });
    const nearest = (key: ArrowKey): Moved => ({ to: '近い', trail: [['来た', OPPOSITE[key]], ['自分', key]] });

    describe.each(ARROWS)('%s', (key) => {
        it('3 つの条件がそろえば、いちばん近いノードではなく来たノードへ戻り、道が 1 つ縮む', () => {
            expect(comeBack(returning(), key)).toEqual(back());
            expect(press(turn(returning(), key), key)).toEqual({ to: '近い', trail: [['自分', key]] });
        });

        it('来たノードが線の先でなければ、いちばん近いノードへ動く', () => {
            expect(comeBack(returning(40, false), key)).toEqual(nearest(key));
            // 線の向きが逆でも、押したキーの線の先ではない
            expect(comeBack({ ...returning(), lines: [['来た', '自分']] }, key)).toEqual(nearest(key));
        });

        it('来たノードの手前に別のノードがあれば、いちばん近いノードへ動く', () => {
            // 来たノードとのすき間の差は、38 で 2 (手前ではない)、37 で 3 (手前)
            expect(comeBack(returning(38), key)).toEqual(back());
            expect(comeBack(returning(37), key)).toEqual(nearest(key));
            // 手前のノードも線の先のとき
            const bothLinked: readonly Line[] = [['自分', '近い'], ['自分', '来た']];
            expect(comeBack({ ...returning(38), lines: bothLinked }, key)).toEqual(back());
            expect(comeBack({ ...returning(37), lines: bothLinked }, key)).toEqual(nearest(key));
        });

        it('進む向きで、小さいほうの箱の半分以上が重なるときだけ戻る', () => {
            // 近いは 110 から 170 (幅 60 で、半分は 30)。来たは 140 からで 30 重なり、141 からで 29 重なる
            expect(comeBack(columns(60, 140, 100), key)).toEqual(back());
            expect(comeBack(columns(60, 141, 100), key)).toEqual(nearest(key));
            // 来たのほうが小さい。近いは 110 から 210、来たは幅 60。180 からで 30 重なり、181 からで 29 重なる
            expect(comeBack(columns(100, 180, 60), key)).toEqual(back());
            expect(comeBack(columns(100, 181, 60), key)).toEqual(nearest(key));
        });
    });

    // 左から右の図。列のすき間は 50。進む線は 1 列ごとに 60 下がり (横のずれ 20)、
    // 戻る向きの正面には、いつも「脇」がいる (近さ 50。線の先の近さは 50 + 40 = 90)
    const STAIRS: Shape = {
        boxes: {
            一: box(0, 0),
            脇一: box(0, 60),
            二: box(150, 60),
            脇二: box(150, 120),
            三: box(300, 120),
            脇三: box(300, 180),
            四: box(450, 180),
        },
        lines: [['一', '二'], ['二', '三'], ['三', '四']],
    };

    it('3 つ進んだら、反対のキー 3 回で同じ道を戻る', () => {
        const forward: readonly ArrowKey[] = ['ArrowRight', 'ArrowRight', 'ArrowRight'];
        expect(walk(STAIRS, '一', forward)).toEqual({
            visited: ['二', '三', '四'],
            trail: [['一', 'ArrowRight'], ['二', 'ArrowRight'], ['三', 'ArrowRight']],
        });
        expect(walk(STAIRS, '一', [...forward, 'ArrowLeft', 'ArrowLeft', 'ArrowLeft'])).toEqual({
            visited: ['二', '三', '四', '三', '二', '一'],
            trail: [],
        });
    });

    it('来た道がなければ、同じ図でも正面のノードへ動く', () => {
        expect(go(STAIRS, 'ArrowLeft', '四')).toBe('脇三');
        expect(go(STAIRS, 'ArrowLeft', '三')).toBe('脇二');
        expect(go(STAIRS, 'ArrowLeft', '二')).toBe('脇一');
    });

    it('戻ったあとにまた進めば、道が伸びる', () => {
        expect(walk(STAIRS, '一', ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowRight'])).toEqual({
            visited: ['二', '三', '二', '三'],
            trail: [['一', 'ArrowRight'], ['二', 'ArrowRight']],
        });
    });

    it('線がなくても、いちばん近いノードとして来たノードに着いたら道が縮む', () => {
        // 縦に並ぶ兄弟。すき間 20
        const shape: Shape = { boxes: { 一: box(0, 0), 二: box(0, 60), 三: box(0, 120) } };
        expect(walk(shape, '一', ['ArrowDown', 'ArrowDown', 'ArrowUp'])).toEqual({ visited: ['二', '三', '二'], trail: [['一', 'ArrowDown']] });
        expect(walk(shape, '一', ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp'])).toEqual({ visited: ['二', '三', '二', '一'], trail: [] });
    });

    it('行き先がなければ、道は変わらない', () => {
        const trail: readonly Step[] = [['一', 'ArrowRight'], ['二', 'ArrowDown']];
        for (const key of ARROWS) expect(press({ boxes: { 自分: SELF } }, key, '自分', trail)).toEqual({ to: null, trail });
    });

    it('直前のキーの反対でなければ戻らず、いちばん近いノードへ動いて道が伸びる', () => {
        for (const last of ['ArrowRight', 'ArrowUp', 'ArrowDown'] as const) {
            expect(press(returning(), 'ArrowRight', '自分', [['来た', last]])).toEqual({ to: '近い', trail: [['来た', last], ['自分', 'ArrowRight']] });
        }
    });

    it('直前のキーの反対でなければ、来たノードに着いても道は縮まない', () => {
        // 来たノードだけがあり、線の先として着く
        const shape = { boxes: { 自分: SELF, 来た: box(140, 60) }, lines: [['自分', '来た']] } as const satisfies Shape;
        expect(press(shape, 'ArrowRight', '自分', [['来た', 'ArrowUp']])).toEqual({ to: '来た', trail: [['来た', 'ArrowUp'], ['自分', 'ArrowRight']] });
    });

    it('見るのは、いちばん新しい 1 つだけ', () => {
        const older: readonly Step[] = [['来た', 'ArrowLeft'], ['ほか', 'ArrowLeft']];
        expect(press(returning(), 'ArrowRight', '自分', older)).toEqual({ to: '近い', trail: [...older, ['自分', 'ArrowRight']] });
        const sideways: readonly Step[] = [['来た', 'ArrowLeft'], ['ほか', 'ArrowDown']];
        expect(press(returning(), 'ArrowRight', '自分', sideways)).toEqual({ to: '近い', trail: [...sideways, ['自分', 'ArrowRight']] });
    });

    it('戻ったときに外すのは、いちばん新しい 1 つだけ', () => {
        const trail: readonly Step[] = [['一', 'ArrowDown'], ['二', 'ArrowLeft'], ['来た', 'ArrowLeft']];
        expect(press(returning(), 'ArrowRight', '自分', trail)).toEqual({ to: '来た', trail: trail.slice(0, 2) });
    });

    it('来たノードが見えなくなっていれば、いちばん近いノードへ動いて道が伸びる', () => {
        const shape: Shape = { boxes: { 自分: SELF, 近い: box(140, 0) }, lines: [['自分', '来た']] };
        expect(press(shape, 'ArrowRight', '自分', [['来た', 'ArrowLeft']])).toEqual(nearest('ArrowRight'));
    });

    it('受け取った来た道の配列を書き換えない', () => {
        // 1 が自分、2 が正面の近いノード、3 が来たノード (線の先)
        const boxes = new Map([[1, SELF], [2, box(140, 0)], [3, box(140, 60)]]);
        const scene: ArrowScene = { boxes, lines: [{ source: 1, target: 3 }], directions: { outer: 'LR', inner: 'LR' }, frames: [] };
        const presses: ReadonlyArray<readonly [ArrowKey, number | null]> = [['ArrowRight', 3], ['ArrowLeft', null], ['ArrowDown', 3]];
        for (const [key, to] of presses) {
            const trail: ArrowStep[] = [{ from: 2, key: 'ArrowDown' }, { from: 3, key: 'ArrowLeft' }];
            expect(nearestTarget(key, 1, scene, trail).to).toBe(to);
            expect(trail).toEqual([{ from: 2, key: 'ArrowDown' }, { from: 3, key: 'ArrowLeft' }]);
        }
    });
});

describe('名前が空の項目と、端の図', () => {
    it('幅か高さが 0 の相手は、すき間が 2px なら行き先にならず、3px ならなる', () => {
        for (const [width, height] of [[0, 0], [0, 40], [40, 0]] as const) {
            expect(go(single(box(102, 10, width, height)), 'ArrowRight')).toBeNull();
            expect(go(single(box(103, 10, width, height)), 'ArrowRight')).toBe('相手');
        }
        // 幅も高さもある相手は、2px でも、2px 重なっていても行き先になる
        expect(go(single(box(102, 10, 40, 20)), 'ArrowRight')).toBe('相手');
        expect(go(single(box(98, 10, 40, 20)), 'ArrowRight')).toBe('相手');
        expect(go(single(box(98, 10, 0, 0)), 'ArrowRight')).toBeNull();
    });

    it('すき間の決まりは、どのキーでも、線の先でも同じ', () => {
        for (const key of ARROWS) {
            for (const linked of [false, true]) {
                expect(go(turn(single(box(102, 10, 0, 0), linked), key), key)).toBeNull();
                expect(go(turn(single(box(103, 10, 0, 0), linked), key), key)).toBe('相手');
            }
        }
    });

    it('縦に並ぶ兄弟の中の名前が空の項目は、↑ ↓ で選べる', () => {
        // 空は、兄弟の左の辺とちょうど同じ x = 0 に立つ (横のずれ 0)。すき間は上から 20、下から 40
        const shape: Shape = { boxes: { 上: box(0, 0), 空: box(0, 60, 0, 0), 下: box(0, 100) } };
        expect(go(shape, 'ArrowDown', '上')).toBe('空');
        expect(go(shape, 'ArrowUp', '下')).toBe('空');
        expect(go(shape, 'ArrowDown', '空')).toBe('下');
        expect(go(shape, 'ArrowUp', '空')).toBe('上');
    });

    it('上下の兄弟の ← は、左の辺がそろった名前が空の項目ではなく、親へ動く', () => {
        // 空: すき間 0、横のずれ 20。候補に入れると、親 (すき間 50、横のずれ 20) の手前になって空へ動く
        const shape = (x: number): Shape => ({
            boxes: { 自分: SELF, 空: box(x, 60, 0, 0), 親: box(-150, 60) },
            lines: [['親', '自分'], ['親', '空']],
        });
        expect(go(shape(0), 'ArrowLeft')).toBe('親');
        // すき間 3 なら候補に入り、親の手前になる
        expect(go(shape(-3), 'ArrowLeft')).toBe('空');
    });

    it('名前が空の項目からは、4 つのキーで動ける', () => {
        const shape: Shape = { boxes: { 自分: box(0, 20, 0, 0), 左: box(-150, 0), 右: box(50, 0), 上: box(-50, -60), 下: box(-50, 60) } };
        expect(keysOf(shape)).toEqual({ ArrowLeft: '左', ArrowRight: '右', ArrowUp: '上', ArrowDown: '下' });
    });

    it('選んだノードの幅か高さが 0 でも、すき間が 2px の相手は行き先にならず、3px ならなる', () => {
        for (const [width, height] of [[0, 0], [0, 40], [40, 0]] as const) {
            const shape = (gap: number): Shape => ({ boxes: { 自分: box(0, 20, width, height), 相手: box(width + gap, 20) } });
            expect(go(shape(2), 'ArrowRight')).toBeNull();
            expect(go(shape(3), 'ArrowRight')).toBe('相手');
        }
    });

    it('兄弟が並ぶ向きと直角のキーでは、名前が空の項目から、左の辺 (上から下の図では上の辺) がそろった兄弟へ動かない', () => {
        const column: Shape = { boxes: { 上: box(0, 0), 空: box(0, 60, 0, 0), 下: box(0, 100) } };
        expect(go(column, 'ArrowRight', '空')).toBeNull();
        expect(go(column, 'ArrowLeft', '空')).toBeNull();
        const row: Shape = { boxes: { 左: box(0, 0), 空: box(140, 0, 0, 0), 右: box(180, 0) } };
        expect(go(row, 'ArrowDown', '空')).toBeNull();
        expect(go(row, 'ArrowUp', '空')).toBeNull();
    });

    it('ルートだけの図では、どのキーでも行き先がない', () => {
        for (const direction of ['LR', 'TB'] as const) {
            for (const key of ARROWS) {
                expect(press({ boxes: { 自分: SELF }, outer: direction, inner: direction }, key)).toEqual({ to: null, trail: [] });
            }
        }
    });

    it('選んだノードの箱がなければ、行き先はなく、道も変わらない', () => {
        const shape: Shape = {
            boxes: { 左: box(-150, 0), 右: box(150, 0), 上: box(0, -90), 下: box(0, 90) },
            lines: [['自分', '右'], ['左', '自分']],
        };
        const trail: readonly Step[] = [['左', 'ArrowRight']];
        for (const key of ARROWS) {
            expect(press(shape, key, '自分', trail)).toEqual({ to: null, trail });
            expect(press({ boxes: {} }, key, '自分', trail)).toEqual({ to: null, trail });
        }
    });
});
