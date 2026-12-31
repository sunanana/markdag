// 何も選んでいないときに矢印キーで選ぶノードを決める部品 (DOM を使わない) と、選択にかかわる型を確かめる。
// 選んでいるノードから動く先は editor-nearest-target.test.ts で確かめる
// 部品の形 (このテストが確かめる約束):
//     type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'
//     type NavigationNode = Pick<OutlineNode, 'id' | 'parent'>
//         木の形は parent だけで渡す。子と兄弟の文書の順は配列の順 (parsed.nodes をそのまま渡せる)
//     interface Point { x: number; y: number }
//     startNode(pointer: Point | null, nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>): number | null
//         何も選んでいないときに矢印キーで選ぶノード。pointer はカーソルの位置 (rects と同じ座標)。カーソルがウィンドウの外なら null で、ルートを返す。
//         そうでなければ rects にあるノードのうちカーソルにいちばん近いもの
// 近さを箱までの距離で測るか中心までの距離で測るかは決めない (どちらで測っても同じ答えになる配置だけを使う)
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OutlineNode, Rect } from '../src/core';
import type { EditorOptions, EditorSelection, MarkdagEditor } from '../src/editor';
import { nearestTarget, startNode, type ArrowKey, type ArrowScene, type ArrowStep, type NavigationNode, type Point } from '../src/editor/navigation';

// 部品が入力を書き換えないよう、凍らせて渡す
function tree(parents: ReadonlyArray<number | null>): readonly NavigationNode[] {
    return Object.freeze(parents.map((parent, index) => Object.freeze({ id: index + 1, parent })));
}

const box = (x: number, y: number, width = 100, height = 40): Rect => Object.freeze({ x, y, width, height });

function rectsOf(entries: ReadonlyArray<readonly [number, Rect]>): ReadonlyMap<number, Rect> {
    return new Map(entries);
}

// 左から右へ広がる図 (ルート、子の列、孫の列)。同じ親の子は上から文書の順に並ぶ
//   1 Root
//   ├─ 2 A
//   │   ├─ 3 A1
//   │   ├─ 4 A2
//   │   └─ 5 A3
//   └─ 6 B
//       ├─ 7 B1
//       └─ 8 B2
const NODES = tree([null, 1, 2, 2, 2, 1, 6, 6]);
const LAID_OUT = rectsOf([
    [1, box(0, 200)],
    [2, box(200, 100)],
    [3, box(400, 40)],
    [4, box(400, 100)],
    [5, box(400, 160)],
    [6, box(200, 300)],
    [7, box(400, 280)],
    [8, box(400, 340)],
]);

describe('何も選んでいないときに選ぶノード (startNode)', () => {
    it('カーソルがウィンドウの外 (null) ならルートを選ぶ (B-089)', () => {
        expect(startNode(null, NODES, LAID_OUT)).toBe(1);
        // ルートが画面の外へパンされていても (矩形がどこにあっても) ルート
        const panned = rectsOf([...LAID_OUT, [1, box(-900, -700)]]);
        expect(startNode(null, NODES, panned)).toBe(1);
    });

    it('カーソルがノードの箱の上なら、そのノードを選ぶ (B-089)', () => {
        const center = (rect: Rect): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        for (const [id, rect] of LAID_OUT) expect(startNode(center(rect), NODES, LAID_OUT), `ノード ${id}`).toBe(id);
    });

    it('カーソルが何もないところなら、いちばん近いノードを選ぶ (B-089)', () => {
        // どれも、箱までの距離と中心までの距離のどちらで測っても同じノードがいちばん近い点
        const cases: Array<{ pointer: Point; expected: number }> = [
            // A1 の右
            { pointer: { x: 530, y: 60 }, expected: 3 },
            // B2 の下
            { pointer: { x: 450, y: 410 }, expected: 8 },
            // ルートの左
            { pointer: { x: -40, y: 220 }, expected: 1 },
            // A の左上
            { pointer: { x: 180, y: 70 }, expected: 2 },
            // 図の全体から遠く離れた右下 (B2 がいちばん近い)
            { pointer: { x: 2000, y: 1500 }, expected: 8 },
        ];
        for (const { pointer, expected } of cases) expect(startNode(pointer, NODES, LAID_OUT), JSON.stringify(pointer)).toBe(expected);
    });

    it('近さは rects にある (見えている) ノードだけで比べる (B-089)', () => {
        // A1 の左の点。開いた図では A1、A を閉じた図では見えていない A1 を選ばず、見えている中でいちばん近い A を選ぶ
        const pointer: Point = { x: 380, y: 50 };
        expect(startNode(pointer, NODES, LAID_OUT)).toBe(3);
        const folded = rectsOf([...LAID_OUT].filter(([id]) => ![3, 4, 5].includes(id)));
        expect(startNode(pointer, NODES, folded)).toBe(2);
    });
});

describe('型', () => {
    it('型: parsed.nodes (OutlineNode[]) と view.nodeRects の値をそのまま渡せ、戻り値はノードの id か null', () => {
        expectTypeOf<OutlineNode>().toExtend<NavigationNode>();
        expectTypeOf<OutlineNode[]>().toExtend<readonly NavigationNode[]>();
        expectTypeOf<Map<number, Rect>>().toExtend<ReadonlyMap<number, Rect>>();
        expectTypeOf(nearestTarget).parameters.toEqualTypeOf<[ArrowKey, number, ArrowScene, readonly ArrowStep[]]>();
        expectTypeOf(nearestTarget).returns.toEqualTypeOf<{ to: number | null; trail: readonly ArrowStep[] }>();
        expectTypeOf(startNode).parameters.toEqualTypeOf<[Point | null, readonly NavigationNode[], ReadonlyMap<number, Rect>]>();
        expectTypeOf(startNode).returns.toEqualTypeOf<number | null>();
        // 名前は KeyboardEvent の key と同じ
        expectTypeOf<ArrowKey>().toEqualTypeOf<'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'>();
    });

    it('型: MarkdagEditor の getSelection は EditorSelection を返し、EditorOptions の onSelectionChange は EditorSelection を受ける (1.2。2 つ以上のグループは編集の層の選択の型だけに足す)', () => {
        expectTypeOf<MarkdagEditor['getSelection']>().toEqualTypeOf<() => EditorSelection>();
        expectTypeOf<NonNullable<EditorOptions['onSelectionChange']>>().toEqualTypeOf<(selection: EditorSelection) => void>();
        expectTypeOf<EditorOptions>().toHaveProperty('onSelectionChange');
    });
});
