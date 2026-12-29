// 並べ終えた矩形をそのまま使って、線の道筋だけを求める入口
import { describe, expect, test } from 'vitest';
import type { LayoutInput } from '../src/layout/input-types';
import { layoutDocument, routeDocument } from '../src/layout/layout';
import type { GroupDef } from '../src/model/model';

// 1 根 / 2 企画 / 3 画面 (ui) / 4, 5 その子 (ui) / 6 公開 / 7 告知
const PARENTS: Array<number | null> = [null, 1, 1, 3, 3, 1, 6];
const input: LayoutInput = {
    name: 'route',
    nodes: PARENTS.map((_, index) => ({ id: index + 1, label: `n${index + 1}`, width: 40 + index * 6, height: 20, groups: [] })),
    treeEdges: PARENTS.flatMap((parent, index) => (parent === null ? [] : [{ source: parent, target: index + 1 }])),
    relations: [
        { kind: 'chain', source: 2, target: 4, origin: 'r' },
        { kind: 'chain', source: 5, target: 6, origin: 'r' },
        { kind: 'depends', source: 7, target: 2, origin: 'r' },
    ],
    suppressRootLine: [],
    folded: [],
};
const ui: GroupDef = { id: 'ui', label: 'ui', color: '#888', boundary: true, defined: true };
const model = { groups: [ui], groupsOf: new Map(PARENTS.map((_, index): [number, string[]] => [index + 1, index >= 2 && index <= 4 ? ['ui'] : []])) };

describe('並べ終えた矩形から、線の道筋だけを求める', () => {
    for (const direction of ['LR', 'TB'] as const) {
        const laid = layoutDocument(input, model, { direction });

        test(`${direction}: 配置と同じ矩形を渡すと、配置が返す道筋と同じ`, () => {
            const routing = routeDocument(input, model, laid.rects, { direction });
            expect(routing.lines).toEqual(laid.routing.lines);
            expect(routing.joins).toEqual(laid.routing.joins);
            expect(routing.lines).toHaveLength(laid.edges.length);
        });

        test(`${direction}: 全部を同じだけずらした矩形を渡すと、道筋も同じだけずれる`, () => {
            const moved = new Map([...laid.rects].map(([id, rect]) => [id, { ...rect, x: rect.x + 100, y: rect.y - 30 }]));
            const routing = routeDocument(input, model, moved, { direction });
            routing.lines.forEach(({ points }, index) => {
                const own = laid.routing.lines[index]?.points ?? [];
                expect(points).toHaveLength(own.length);
                points.forEach(([x, y], at) => {
                    expect(x).toBeCloseTo((own[at]?.[0] ?? 0) + 100);
                    expect(y).toBeCloseTo((own[at]?.[1] ?? 0) - 30);
                });
            });
        });
    }

    test('矩形のないノードにつながる線は、引かない', () => {
        const laid = layoutDocument(input, model);
        const rects = new Map([...laid.rects].filter(([id]) => id !== 7));
        const { lines } = routeDocument(input, model, rects);
        expect(lines).toHaveLength(laid.edges.length - 2);
        const ends = lines.map(({ edge }) => laid.edges[edge ?? -1]?.edge).map((edge) => [edge?.source, edge?.target]);
        expect(ends.flat()).not.toContain(7);
    });
});
