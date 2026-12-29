// 差分の線の層に描く線の形と重なりを確かめる。色と動きは CSS が決めるので、ブラウザで見る。
// 期待は要件から導く: 増えた線と消えた線は、変わっていない線と 1 本にまとまっている所も含めて、出発のノードから矢じりまでの全部を描く。
// 両方が通る所では、増えた線の上に消えた線がのる。動いたノードのコピーの道も、横と縦だけで進む
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { visibleDiff } from '../src/diff/diff';
import type { LayoutInput } from '../src/layout/input-types';
import { layoutDocument, type Rect } from '../src/layout/layout';
import { renderDocument } from '../src/model/model';
import { DiffLines, movePath } from '../src/view/diff/lines';
import { prepareViewDiff } from '../src/view/diff/prepare';
import { drawRoutes } from '../src/view/edges/drawn';
import type { Point } from '../src/view/edges/polyline';
import { drawnRoutesOf, lineKeyOf } from '../src/view/edges/routes';
import { passesOf, piecesIn, placesOn } from './edge-paint';
import { randomFrom, slantedIn } from './edge-parts-common';
import { FakeElement, openFakePage } from './search-dom';

const source = (direction: 'LR' | 'TB', target: string): string =>
    ['---', 'markdag:', `    direction: ${direction}`, '    relations:', '        chain:', '            - 設計 --> 実装', '        depends:', `            - 設計 --> ${target}`, '---', '# 予約サイト', '## 設計', '- 下書き', '## 実装', '- 一覧', '- 登録', '## 公開', '- 案内'].join('\n');

beforeEach(() => void openFakePage(() => null as never));
afterEach(() => void vi.unstubAllGlobals());

describe.each(['LR', 'TB'] as const)('増えた線と消えた線: %s', (direction) => {
    function drawn() {
        const [before, after] = [source(direction, '案内'), source(direction, '公開')];
        const view = prepareViewDiff(before, after);
        const { parsed, model } = renderDocument(after, {});
        const lines = new DiffLines(view, 'arrow-', { changeOf: () => undefined, isShown: () => true });
        const seen = visibleDiff(view.diff, { nodes: parsed.nodes, folded: [], detailsHidden: [], tagsHidden: [] });
        const gone = lines.goneIn(seen, () => true);
        const input: LayoutInput = {
            name: 'diff',
            nodes: parsed.nodes.map(({ id, refText, groups }) => ({ id, label: refText, width: 80, height: 20, groups })),
            treeEdges: parsed.nodes.flatMap(({ id, parent }) => (parent === null ? [] : [{ source: parent, target: id }])),
            relations: model.relations,
            suppressRootLine: [],
            folded: [],
        };
        const layout = layoutDocument(input, model, { direction, extraLines: gone });
        const routes = drawRoutes(drawnRoutesOf(layout.routing, { ...layout, extraLines: gone }));
        const all = new Map([...routes.lines, ...routes.extras]);
        lines.sync({ seen, edges: layout.edges.map((placed) => ({ key: lineKeyOf(placed.edge), placed })), aggregates: [], ghostEdges: [], gone, isPlaced: () => true });
        lines.draw({
            shapeOf: (key) => {
                const line = all.get(key);
                return line && { d: line.drawn.d, points: line.route.points, length: line.drawn.length };
            },
            directionOf: () => direction,
            boxOf: (id) => layout.rects.get(id) ?? null,
        }, true);
        const element = lines.element as unknown as FakeElement;
        const lineOf = (mark: string): FakeElement => {
            const [line, ...more] = element.querySelectorAll('.mdag-diff-line').filter(({ dataset }) => dataset.diff === mark);
            if (!line || more.length > 0) throw new Error(`${mark} の線が 1 本でない`);
            return line;
        };
        return { element, all, layout, gone, added: lineOf('added'), removed: lineOf('removed') };
    }

    test('どちらも、出発のノードから矢じりまで途切れない。変わっていない線とまとまっている所も描く', () => {
        const { all, layout, gone, added, removed } = drawn();
        const chain = piecesIn([...all].find(([key]) => key.startsWith('chain:'))?.[1].drawn.d ?? '');
        const ends = { added: layout.edges.find(({ edge }) => edge.kind === 'depends')?.edge, removed: gone[0] };
        for (const [line, end] of [[added, ends.added], [removed, ends.removed]] as const) {
            expect(line.getAttribute('stroke-dasharray')).toBeNull();
            expect(line.getAttribute('marker-end')).toMatch(/^url\(#arrow-/);
            const pieces = piecesIn(line.getAttribute('d') ?? '');
            const [first, last] = [pieces[0], pieces.at(-1)];
            const [from, to] = [layout.rects.get(end?.source as number) as Rect, layout.rects.get(end?.target as number) as Rect];
            const [start, finish] = [first?.kind === 'line' ? first.from : [], last?.kind === 'line' ? last.to : []] as [Point, Point];
            // 横の図は矩形の右の辺から出て左の辺まで、縦の図は下の辺から出て上の辺の 4px 手前まで
            const [along, size] = direction === 'LR' ? ([0, 'width'] as const) : ([1, 'height'] as const);
            const at = direction === 'LR' ? 'x' : 'y';
            expect(start[along]).toBeGreaterThanOrEqual(from[at] + from[size]);
            expect(start[along]).toBeLessThan(from[at] + from[size] + 16);
            expect(finish[along]).toBeCloseTo(to[at] - (direction === 'LR' ? 0 : 4), 1);
            expect(placesOn(pieces, 5).filter(({ piece, into }) => passesOf(chain, piece, into).length > 0).length).toBeGreaterThan(0);
        }
    });

    test('両方が通る所があり、そこでは増えた線の上に消えた線がのる', () => {
        const { element, added, removed } = drawn();
        const [green, red] = [added, removed].map((line) => piecesIn(line.getAttribute('d') ?? '')) as [ReturnType<typeof piecesIn>, ReturnType<typeof piecesIn>];
        expect(placesOn(red, 5).filter(({ piece, into }) => passesOf(green, piece, into).length > 0).length).toBeGreaterThan(0);
        // 層の中では、あとの要素ほど上に描かれる
        const layerOf = (line: FakeElement): number => element.children.findIndex((child) => child.contains(line));
        expect(layerOf(added)).toBeGreaterThanOrEqual(0);
        expect(layerOf(removed)).toBeGreaterThan(layerOf(added));
    });
});

test('コピーの道は、箱が離れていても重なっていても、元の場所の真ん中から今の場所の真ん中まで、横と縦だけで進む (種 401)', () => {
    const random = randomFrom(401);
    const boxOf = (spread: number): Rect => ({ x: random() * spread, y: random() * spread, width: 20 + random() * 200, height: 20 + random() * 80 });
    for (let round = 0; round < 3000; round++) {
        const spread = [30, 200, 1500][round % 3] as number;
        const [from, to, direction] = [boxOf(spread), boxOf(spread), random() < 0.5 ? 'LR' as const : 'TB' as const];
        const path = movePath(from, to, direction);
        const name = `${round} 組目 ${direction} ${JSON.stringify([from, to, path])}`;
        expect(path.flat().every(Number.isFinite), name).toBe(true);
        expect(slantedIn(path), name).toBe(0);
        for (const [point, { x, y, width, height }] of [[path[0], from], [path.at(-1), to]] as Array<[Point, Rect]>) {
            expect(Math.hypot(point[0] - x - width / 2, point[1] - y - height / 2), name).toBeLessThan(0.02);
        }
    }
});
