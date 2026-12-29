// 線の道筋の計算へ渡す値と、結果の番号。
// 残像を入れた図は、番号を 1 から振り直して配置し、結果を元の番号 (残像は、前の番号を負にしたもの) に戻す。
// 戻し忘れた欄が 1 つでもあると、差分の図だけ、線が違うノードにつながる
import { describe, expect, it } from 'vitest';
import { visibleDiff } from '../src/diff/diff';
import type { LayoutInput } from '../src/layout/input-types';
import { layoutDocument, type RouteAnchor, type RoutedLine, type Routing } from '../src/layout/layout';
import { renderDocument, type GraphModel } from '../src/model/model';
import type { OutlineNode } from '../src/parse/document';
import { layoutWithGhosts, planGhosts, restoreRouting, shownGhosts } from '../src/view/diff/ghosts';
import { prepareViewDiff } from '../src/view/diff/prepare';

const inputOf = ({ nodes }: { nodes: OutlineNode[] }, model: GraphModel): LayoutInput => ({
    name: 'routing-ids',
    nodes: nodes.map((node) => ({ id: node.id, label: node.refText, width: node.refText.length * 10 + 16, height: 20, groups: node.groups })),
    treeEdges: nodes.flatMap((node) => (node.parent === null ? [] : [{ source: node.parent, target: node.id }])),
    relations: model.relations,
    suppressRootLine: model.suppressRootLine,
    folded: [],
});

const directionOf = (model: GraphModel): { direction?: 'LR' | 'TB' } => (model.direction === undefined ? {} : { direction: model.direction });

describe('配置に渡す、線の道筋だけの値', () => {
    const source = '---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: TB}\n---\n# 根\n\n## 親\n### 一 %g\n### 二 %g\n';
    const { parsed, model } = renderDocument(source, {});
    const input = inputOf(parsed, model);

    it('枠の入口が返り、線を引かないあいだは道筋が空', () => {
        const { routing } = layoutDocument(input, model);
        expect(routing.frameEntries).toEqual([{ group: 0, member: 3, parent: 2, roots: [3, 4], direction: 'TB', outerDirection: 'LR', drawn: true }]);
    });

    it('測った値、足した線を渡しても、ノードと枠の矩形は変わらない', () => {
        const plain = layoutDocument(input, model);
        const given = layoutDocument(input, model, {
            measured: { titles: new Map(input.nodes.map(({ id }) => [id, { middle: 14, right: 30, open: true }])), labels: new Map([[0, 80]]) },
            extraLines: [{ source: 4, target: 1, kind: 'chain', key: 'x' }],
        });
        expect(given.rects).toEqual(plain.rects);
        expect(given.frames).toEqual(plain.frames);
        expect(given.bounds).toEqual(plain.bounds);
    });

    it('渡した値は Rust まで届く (数でない値は誤りになる)', () => {
        const titled = (middle: number) => ({ measured: { titles: new Map([[1, { middle, right: 0, open: false }]]) } });
        expect(() => layoutDocument(input, model, titled(0))).not.toThrow();
        expect(() => layoutDocument(input, model, titled(NaN))).toThrow();
        expect(() => layoutDocument(input, model, { measured: { labels: new Map([[0, Infinity]]) } })).toThrow();
    });
});

describe('残像を入れた図の、道筋の番号', () => {
    const arrange = (before: string, after: string, options: Parameters<typeof layoutWithGhosts>[2] = {}) => {
        const view = prepareViewDiff(before, after);
        const { parsed, model } = renderDocument(after, {});
        const plan = planGhosts(view, parsed.nodes, model);
        if (plan === null) throw new Error('残像のない例');
        const shown = shownGhosts(plan, visibleDiff(view.diff, { nodes: parsed.nodes, folded: [], detailsHidden: [], tagsHidden: [] }));
        return layoutWithGhosts(inputOf(parsed, model), model, { ...directionOf(model), ...options }, plan, { shown, sizeOf: () => [40, 20] });
    };
    const frontmatter = '---\nmarkdag:\n    groups:\n        g: {boundary: true, direction: TB}\n---\n';
    const before = `${frontmatter}# 根\n\n## 前\n## 親\n### 一 %g\n### 消える %g\n### 二 %g\n`;
    const after = `${frontmatter}# 根\n\n## 前\n## 親\n### 一 %g\n### 二 %g\n`;

    it('枠の入口の根に残像が入り、親と member は元の番号', () => {
        const { layout } = arrange(before, after);
        expect(layout.routing.frameEntries).toEqual([{ group: 0, member: 4, parent: 3, roots: [4, -5, 5], direction: 'TB', outerDirection: 'LR', drawn: true }]);
    });

    it('枠の先頭が残像なら、member も残像の番号', () => {
        const { layout } = arrange(before.replace('### 一 %g\n', '### 先頭 %g\n### 一 %g\n').replace('### 消える %g\n', ''), after);
        expect(layout.routing.frameEntries.map(({ member, roots }) => ({ member, roots }))).toEqual([{ member: -4, roots: [-4, 4, 5] }]);
    });

    it('測った値と足した線は、残像を負の番号で渡せる', () => {
        const plain = arrange(before, after);
        const title = { middle: 10, right: 30, open: true };
        const options = {
            measured: { titles: new Map([[1, title], [-5, title], [-99, title]]), labels: new Map([[0, 50]]) },
            extraLines: [{ source: -5, target: 2, kind: 'depends' as const, key: 'x' }],
        };
        expect(arrange(before, after, options).layout.rects).toEqual(plain.layout.rects);
        expect(() => arrange(before, after, { measured: { titles: new Map([[-5, { ...title, middle: NaN }]]) } })).toThrow();
        // 題の値がなくても、ラベルの幅は届く
        expect(() => arrange(before, after, { measured: { labels: new Map([[0, NaN]]) } })).toThrow();
    });

    it('最上位に残像が並び、枠が描かない根の子だけを囲むときは、入口を返さない', () => {
        const { layout } = arrange(`${frontmatter}# 一 %g\n\n# 二 %g\n\n# 三 %g\n`, `${frontmatter}# 二 %g\n`);
        expect(layout.frames.map(({ members }) => members)).toEqual([[expect.any(Number), 1, expect.any(Number)]]);
        expect(layout.rects.has(0)).toBe(false);
        expect(layout.routing.frameEntries).toEqual([]);
    });

    // 番号の入る欄の全部に、戻す前と戻したあとで違う値を入れる
    it('番号の入る欄を全部戻し、描かない根から出る線を除いて添字を詰める', () => {
        // 振り直した番号 1〜5 の、元の番号。1 は描かない根
        const ids = [0, 7, -3, 8, 9];
        const own = (id: number): number => ids[id - 1] as number;
        const node = (id: number, side: RouteAnchor['side'] = 'left'): RouteAnchor => ({ on: { node: id }, side });
        const frame = (member: number): RouteAnchor => ({ on: { frame: { group: 2, member } }, side: 'top' });
        const join: RouteAnchor = { on: { join: 0 }, side: 'middle' };
        const line = (rest: Partial<RoutedLine>): RoutedLine => ({
            points: [
                [0, 0],
                [10, 0],
            ],
            bundle: 1,
            arrow: false,
            back: false,
            forced: false,
            anchors: [null],
            startAnchors: [null, null],
            endAnchors: [null, null],
            ...rest,
        });
        const routing: Routing = {
            lines: [
                line({ edge: 0 }),
                line({ edge: 1, anchors: [node(2, 'title'), frame(3), join, null], startAnchors: [node(4), null], endAnchors: [frame(5), node(3)], joinAt: 1, split: { segment: 0, length: 5 } }),
                line({ edge: 2, bundle: 4 }),
                line({ extra: 6, startAnchors: [node(5), node(2)] }),
            ],
            joins: [{ point: [5, 5], xAnchor: frame(4), yAnchor: node(5), linesIn: [0, 1, 2], linesOut: [2, 3], aggregates: [3] }],
            frameEntries: [
                { group: 1, member: 3, parent: 2, roots: [3, 4], direction: 'TB', outerDirection: 'LR', drawn: false },
                { group: 0, member: 2, parent: 1, roots: [2, 3], direction: 'TB', outerDirection: 'LR', drawn: true },
            ],
            labelShifts: [{ group: 2, member: 5, dx: 40 }],
            bounds: { x: 0, y: 0, width: 10, height: 10 },
            stats: { forced: 0, overBudget: 0, tight: 0, pushed: 0, widened: 0, hitLimit: false },
        };
        const places = [null, { edge: 0 }, { ghost: 0 }];
        expect(restoreRouting(routing, own, (edge) => places[edge] ?? null)).toEqual({
            ...routing,
            lines: [
                line({ edge: 0, anchors: [node(7, 'title'), frame(-3), join, null], startAnchors: [node(8), null], endAnchors: [frame(9), node(-3)], joinAt: 1, split: { segment: 0, length: 5 } }),
                line({ ghost: 0, bundle: 4 }),
                line({ extra: 6, startAnchors: [node(9), node(7)] }),
            ],
            joins: [{ point: [5, 5], xAnchor: frame(8), yAnchor: node(9), linesIn: [0, 1], linesOut: [1, 2], aggregates: [3] }],
            frameEntries: [{ group: 1, member: -3, parent: 7, roots: [-3, 8], direction: 'TB', outerDirection: 'LR', drawn: false }],
            labelShifts: [{ group: 2, member: 9, dx: 40 }],
        });
    });
});
