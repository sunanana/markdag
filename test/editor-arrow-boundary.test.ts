// 向きの違う範囲の境目にいるノードの矢印キー (縦積みと枠ごとの向きの計画、関門の答え 2/13 = b「見えるとおりに従う」、2026-12-22)。
// 親へ戻るキーと兄弟へ進むキーは外側の向き (親が並べる範囲の向き。そのノードと兄弟が並ぶ向き)、
// 子へ進むキーは内側の向き (そのノードの子が並ぶ向き) で決める。子へ進むキーが外側の兄弟のキーとぶつかるときは子が勝ち、
// 押し出された兄弟のキーは空いたキー (外側の向きなら子へ進んでいたキー) へ移る。
// 境目にいないノード (外側と内側が同じ向き) は段 7 の arrowTargetIn と同じ答え。
// 部品の形 (このテストが確かめる約束。実装役が足す):
//     arrowTargetAcross(directions: { outer: Direction; inner: Direction }, key: ArrowKey, from: number,
//                       nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>): number | null
//         outer は from の親が並べる範囲の向き (呼ぶ側は親の nodeDirection。ルートは inner と同じ)、
//         inner は from の子が並ぶ向き (呼ぶ側は from の nodeDirection)。
//         兄弟は outer の向きの画面の順 (LR は上から、TB は左から) に並べ、端では反対の端へ回る。
//         子は inner の向きの画面の順の最初 (LR は画面でいちばん上、TB は画面でいちばん左)。見えている子がなければ null
//         (閉じた枝を開くのは呼ぶ側。開くキーは childKeyOf(inner))。
// 入力の木と矩形は計画の確認用の見本 (tools/samples/gui の tb-with-lr-frame、lr-with-tb-frame) の形を写した作りもの
import { describe, expect, it } from 'vitest';
import type { Direction, Rect } from '../src/core';
import { arrowTargetAcross, arrowTargetIn, childKeyOf, type ArrowKey, type NavigationNode } from '../src/editor/navigation';

const ARROWS: readonly ArrowKey[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

const box = (x: number, y: number, width = 80, height = 30): Rect => Object.freeze({ x, y, width, height });

interface Sample {
    nodes: readonly NavigationNode[];
    rects: ReadonlyMap<number, Rect>;
    // ノードのいる範囲の向き (view.nodeDirection の代わり)
    direction: ReadonlyMap<number, Direction>;
    id: (label: string) => number;
    label: (id: number | null) => string | null;
}

// [ラベル, 親のラベル, 矩形, 向き] の並び (文書の順) から見本を作る。部品が入力を書き換えないよう凍らせて渡す
function sample(rows: ReadonlyArray<readonly [string, string | null, Rect | null, Direction]>): Sample {
    const ids = new Map(rows.map(([name], index) => [name, index + 1]));
    const id = (name: string): number => {
        const found = ids.get(name);
        if (found === undefined) throw new Error(`「${name}」がない`);
        return found;
    };
    const nodes = Object.freeze(rows.map(([name, parent]) => Object.freeze({ id: id(name), parent: parent === null ? null : id(parent) })));
    const rects = new Map(rows.flatMap(([name, , rect]) => (rect ? [[id(name), rect] as const] : [])));
    const direction = new Map(rows.map(([name, , , dir]) => [id(name), dir]));
    const label = (target: number | null): string | null => (target === null ? null : (rows[target - 1]?.[0] ?? `?${target}`));
    return { nodes, rects, direction, id, label };
}

// 呼ぶ側 (mount の moveSelection) と同じ決め方で外側と内側の向きを出す
function directionsOf(s: Sample, from: number): { outer: Direction; inner: Direction } {
    const inner = s.direction.get(from) ?? 'LR';
    const parent = s.nodes.find((node) => node.id === from)?.parent ?? null;
    return { outer: parent === null ? inner : (s.direction.get(parent) ?? 'LR'), inner };
}

function press(s: Sample, from: string, key: ArrowKey): string | null {
    const id = s.id(from);
    return s.label(arrowTargetAcross(directionsOf(s, id), key, id, s.nodes, s.rects));
}

function keysOf(s: Sample, from: string): Record<ArrowKey, string | null> {
    return Object.fromEntries(ARROWS.map((key) => [key, press(s, from, key)])) as Record<ArrowKey, string | null>;
}

// tb-with-lr-frame.md: 上から下の図 (direction: TB) の中に、左から右の枠 build (実装 とその子)
//                 新機能
//     設計           実装 ─ フロント         検証
//  画面 API DB           └ バック             E2E
const TB_WITH_LR_FRAME = sample([
    ['新機能', null, box(400, 0), 'TB'],
    ['設計', '新機能', box(120, 100), 'TB'],
    ['画面', '設計', box(0, 200), 'TB'],
    ['API', '設計', box(120, 200), 'TB'],
    ['DB', '設計', box(240, 200), 'TB'],
    ['実装', '新機能', box(400, 100), 'LR'],
    ['フロント', '実装', box(540, 70), 'LR'],
    ['バック', '実装', box(540, 130), 'LR'],
    ['検証', '新機能', box(700, 100), 'TB'],
    ['E2E', '検証', box(700, 200), 'TB'],
]);

// lr-with-tb-frame.md: 左から右の図 (direction を書かない) の中に、上から下の枠 design (設計 とその子)
//            設計
//          画面  API
//  新機能
//            実装 ─ フロント
//                 └ バック
const LR_WITH_TB_FRAME = sample([
    ['新機能', null, box(0, 150), 'LR'],
    ['設計', '新機能', box(200, 40), 'TB'],
    ['画面', '設計', box(140, 120), 'TB'],
    ['API', '設計', box(260, 120), 'TB'],
    ['実装', '新機能', box(200, 240), 'LR'],
    ['フロント', '実装', box(340, 210), 'LR'],
    ['バック', '実装', box(340, 270), 'LR'],
]);

// tb-with-lr-frame の変種: 左から右の枠を最後の兄弟 (検証) に付けた形。押し出された後の兄弟のキーが端で回るかを見る
const TB_WITH_LR_LAST = sample([
    ['新機能', null, box(400, 0), 'TB'],
    ['設計', '新機能', box(120, 100), 'TB'],
    ['画面', '設計', box(120, 200), 'TB'],
    ['実装', '新機能', box(400, 100), 'TB'],
    ['フロント', '実装', box(400, 200), 'TB'],
    ['検証', '新機能', box(700, 100), 'LR'],
    ['E2E', '検証', box(840, 70), 'LR'],
    ['手動', '検証', box(840, 130), 'LR'],
]);

// lr-with-tb-frame の変種: 兄弟を 3 つにし、上から下の枠を最初 (設計) と最後 (検証) の兄弟に付けた形
const LR_WITH_TB_THREE = sample([
    ['新機能', null, box(0, 250), 'LR'],
    ['設計', '新機能', box(200, 40), 'TB'],
    ['画面', '設計', box(140, 120), 'TB'],
    ['API', '設計', box(260, 120), 'TB'],
    ['実装', '新機能', box(200, 250), 'LR'],
    ['フロント', '実装', box(340, 250), 'LR'],
    ['検証', '新機能', box(200, 400), 'TB'],
    ['E2E', '検証', box(140, 480), 'TB'],
    ['手動', '検証', box(260, 480), 'TB'],
]);

// tb-with-lr-frame の変種: 左から右の枠のノード (実装) に子がない形
const TB_WITH_LR_LEAF = sample([
    ['新機能', null, box(400, 0), 'TB'],
    ['設計', '新機能', box(120, 100), 'TB'],
    ['画面', '設計', box(120, 200), 'TB'],
    ['実装', '新機能', box(400, 100), 'LR'],
    ['検証', '新機能', box(700, 100), 'TB'],
    ['E2E', '検証', box(700, 200), 'TB'],
]);

// lr-with-tb-frame の変種: 上から下の枠のノード (設計) に子がない形
const LR_WITH_TB_LEAF = sample([
    ['新機能', null, box(0, 150), 'LR'],
    ['設計', '新機能', box(200, 40), 'TB'],
    ['実装', '新機能', box(200, 240), 'LR'],
    ['フロント', '実装', box(340, 240), 'LR'],
]);

// 閉じた枝: 子の矩形がない (見えていない) 形
function folded(s: Sample, name: string): Sample {
    const parent = s.id(name);
    const rects = new Map([...s.rects].filter(([id]) => s.nodes.find((node) => node.id === id)?.parent !== parent));
    return { ...s, rects };
}

// direction を書かない図 (editor-navigation.test.ts と同じ形): どのノードも LR
const PLAIN = sample([
    ['Root', null, box(0, 200), 'LR'],
    ['A', 'Root', box(200, 100), 'LR'],
    ['A1', 'A', box(400, 40), 'LR'],
    ['A2', 'A', box(400, 100), 'LR'],
    ['A3', 'A', box(400, 160), 'LR'],
    ['B', 'Root', box(200, 300), 'LR'],
    ['B1', 'B', box(400, 280), 'LR'],
    ['B2', 'B', box(400, 340), 'LR'],
]);

describe('境目のノード: 親と兄弟は外側の向き、子は内側の向き (関門 2/13 = b)', () => {
    it('tb-with-lr-frame「実装」(上から下の図の中の左から右の枠の根): ↑ 親 新機能、← 左の兄弟 設計、→ 子 フロント、↓ 右の兄弟 検証', () => {
        expect(keysOf(TB_WITH_LR_FRAME, '実装')).toEqual({ ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: 'フロント', ArrowDown: '検証' });
    });

    it('lr-with-tb-frame「設計」(左から右の図の中の上から下の枠の根): ← 親 新機能、↑ 前の兄弟 (最初なので回って 実装)、↓ 子 画面、→ 後の兄弟 実装', () => {
        expect(keysOf(LR_WITH_TB_FRAME, '設計')).toEqual({ ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: '画面', ArrowRight: '実装' });
    });

    it('兄弟が 3 つの左から右の図の最初の兄弟「設計」(上から下の枠): ↑ は回って最後の 検証、→ は後の 実装', () => {
        expect(keysOf(LR_WITH_TB_THREE, '設計')).toEqual({ ArrowLeft: '新機能', ArrowUp: '検証', ArrowDown: '画面', ArrowRight: '実装' });
    });

    it('押し出された後の兄弟のキーは最後の兄弟では最初へ回る: 上から下の図の最後の「検証」(左から右の枠) の ↓ は 設計', () => {
        expect(keysOf(TB_WITH_LR_LAST, '検証')).toEqual({ ArrowUp: '新機能', ArrowLeft: '実装', ArrowRight: 'E2E', ArrowDown: '設計' });
    });

    it('押し出された後の兄弟のキーは最後の兄弟では最初へ回る: 左から右の図の最後の「検証」(上から下の枠) の → は 設計', () => {
        expect(keysOf(LR_WITH_TB_THREE, '検証')).toEqual({ ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: 'E2E', ArrowRight: '設計' });
    });

    it('子のない境目のノード: 子へ進むキーは何もしない (null)、押し出された兄弟は空いたキーのまま (AI の既定)', () => {
        expect(keysOf(TB_WITH_LR_LEAF, '実装')).toEqual({ ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: null, ArrowDown: '検証' });
        expect(keysOf(LR_WITH_TB_LEAF, '設計')).toEqual({ ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: null, ArrowRight: '実装' });
    });

    it('閉じた枝の境目のノード: 子へ進むキーは null (開くのは呼ぶ側)、開くキーは childKeyOf(内側の向き)、ほかのキーは開いているときと同じ', () => {
        const tb = folded(TB_WITH_LR_FRAME, '実装');
        expect(keysOf(tb, '実装')).toEqual({ ArrowUp: '新機能', ArrowLeft: '設計', ArrowRight: null, ArrowDown: '検証' });
        expect(childKeyOf(directionsOf(tb, tb.id('実装')).inner)).toBe('ArrowRight');
        const lr = folded(LR_WITH_TB_FRAME, '設計');
        expect(keysOf(lr, '設計')).toEqual({ ArrowLeft: '新機能', ArrowUp: '実装', ArrowDown: null, ArrowRight: '実装' });
        expect(childKeyOf(directionsOf(lr, lr.id('設計')).inner)).toBe('ArrowDown');
    });

    it('境目の子のうち最初は内側の向きの画面の順で選ぶ: 左から右の枠はいちばん上、上から下の枠はいちばん左', () => {
        // 文書の順と画面の順を逆にした矩形 (フロントを下、バックを上 / 画面を右、API を左) でも画面の順に従う
        const tb = { ...TB_WITH_LR_FRAME, rects: new Map([...TB_WITH_LR_FRAME.rects, [TB_WITH_LR_FRAME.id('フロント'), box(540, 130)], [TB_WITH_LR_FRAME.id('バック'), box(540, 70)]]) };
        expect(press(tb, '実装', 'ArrowRight')).toBe('バック');
        const lr = { ...LR_WITH_TB_FRAME, rects: new Map([...LR_WITH_TB_FRAME.rects, [LR_WITH_TB_FRAME.id('画面'), box(260, 120)], [LR_WITH_TB_FRAME.id('API'), box(140, 120)]]) };
        expect(press(lr, '設計', 'ArrowDown')).toBe('API');
    });
});

describe('境目にいないノードは段 7 のまま', () => {
    it('tb-with-lr-frame「フロント」(左から右の枠の中): ← 親 実装、↑ ↓ 兄弟 (端で回る)、→ 子がないので null', () => {
        expect(keysOf(TB_WITH_LR_FRAME, 'フロント')).toEqual({ ArrowLeft: '実装', ArrowUp: 'バック', ArrowDown: 'バック', ArrowRight: null });
    });

    it('lr-with-tb-frame「画面」(上から下の枠の中): ↑ 親 設計、← → 兄弟 (端で回る)、↓ 子がないので null', () => {
        expect(keysOf(LR_WITH_TB_FRAME, '画面')).toEqual({ ArrowUp: '設計', ArrowLeft: 'API', ArrowRight: 'API', ArrowDown: null });
    });

    it('tb-with-lr-frame「設計」(上から下の範囲): ↑ 親、↓ いちばん左の子 画面、← 回って 検証、→ 実装', () => {
        expect(keysOf(TB_WITH_LR_FRAME, '設計')).toEqual({ ArrowUp: '新機能', ArrowDown: '画面', ArrowLeft: '検証', ArrowRight: '実装' });
    });

    it('lr-with-tb-frame「実装」(左から右の範囲): ← 親、→ 子 フロント、↑ ↓ 兄弟 設計 (端で回る)', () => {
        expect(keysOf(LR_WITH_TB_FRAME, '実装')).toEqual({ ArrowLeft: '新機能', ArrowRight: 'フロント', ArrowUp: '設計', ArrowDown: '設計' });
    });

    it('ルートは外側と内側を同じ向きにする: 上から下の図の 新機能 は ↓ でいちばん左の子 設計、ほかは null', () => {
        expect(keysOf(TB_WITH_LR_FRAME, '新機能')).toEqual({ ArrowUp: null, ArrowDown: '設計', ArrowLeft: null, ArrowRight: null });
    });

    it('外側と内側が同じ向きなら、どの見本のどのノードとキーでも arrowTargetIn と同じ答え', () => {
        for (const s of [TB_WITH_LR_FRAME, LR_WITH_TB_FRAME, TB_WITH_LR_LAST, LR_WITH_TB_THREE, TB_WITH_LR_LEAF, LR_WITH_TB_LEAF, PLAIN]) {
            for (const node of s.nodes) {
                for (const direction of ['LR', 'TB'] as const) {
                    for (const key of ARROWS) {
                        expect(arrowTargetAcross({ outer: direction, inner: direction }, key, node.id, s.nodes, s.rects), `${s.label(node.id)} ${direction} ${key}`).toBe(
                            arrowTargetIn(direction, key, node.id, s.nodes, s.rects),
                        );
                    }
                }
            }
        }
    });

    it('direction を書かない図: 左から右の決まりのまま (← 親、→ いちばん上の子、↑ ↓ 兄弟で端で回る)', () => {
        expect(keysOf(PLAIN, 'A')).toEqual({ ArrowLeft: 'Root', ArrowRight: 'A1', ArrowUp: 'B', ArrowDown: 'B' });
        expect(keysOf(PLAIN, 'A3')).toEqual({ ArrowLeft: 'A', ArrowRight: null, ArrowUp: 'A2', ArrowDown: 'A1' });
        expect(keysOf(PLAIN, 'Root')).toEqual({ ArrowLeft: null, ArrowRight: 'A', ArrowUp: null, ArrowDown: null });
    });
});
