import { describe, expect, it } from 'vitest';
import { buildModel, parseDocument } from '../src/index';
import type { LayoutInput } from '../src/layout/input-types';
import { LAYOUT_DEFAULTS, layoutDocument, type DocumentLayout, type Rect } from '../src/layout/layout';

// 線の端と集約の経路を、公開の包み layoutDocument (wasm の layout_document) を通して読む (design.md 3.5、15.5)。
// Rust の結果の配列の組が Map に戻ること (nodeDirections)、集約の一覧 (aggregates) と枠の room が届くこと、
// direction を書かない図には新しい欄が出ないことを見る。配置の細部の関係は Rust の試験 (tests/edges_directed.rs) が見るので、
// ここでは境界を越えて値が読めることと、端と points の関係だけを確かめる。px は断定しない (許容 0.5)。
// 入力の Markdown は見本 (design/samples/ の release*.md) の写し。ノードの大きさは Rust の試験と同じ疑似の値

const TOL = 0.5;

const RELEASE_BODY = `# 新機能リリースの流れ

## 要件定義

## 設計 %design
### 画面設計
### API設計

## 実装 %build
### フロントエンド
- [x] 一覧画面
- [ ] 登録フォーム
- [ ] テスト
### バックエンド
- [x] 検索API
- [ ] 登録API
- [ ] テスト

## 検証 %qa
- [ ] 結合テスト
- [ ] 受入テスト

## **公開**
`;

const GROUPS: Array<[string, string, string]> = [
    ['design', '設計チーム', '#3B7DD8'],
    ['build', '開発チーム', '#8A5FC2'],
    ['qa', '品質保証', '#E0A100'],
];

// 見本 release*.md。direction が undefined なら書かない図。joins が真なら -c の形
function release(direction: string | undefined, groupDirection: string | undefined, joins: boolean): string {
    const lines = ['---', 'title: 新機能リリースの流れ', 'markdag:'];
    if (direction !== undefined) lines.push(`    direction: ${direction}`);
    lines.push('    relations:', '        chain:');
    if (joins) lines.push('            - 要件定義 --> 設計', '        join:', '            - 設計/* --> 実装', '            - 実装/* --> 検証', '            - 検証/* --> 公開');
    else lines.push('            - 要件定義 --> 設計 --> 実装 --> 検証 --> 公開');
    lines.push('    groups:');
    for (const [id, label, color] of GROUPS) {
        lines.push(`        ${id}:`, `            label: ${label}`, `            color: "${color}"`, '            boundary: true');
        if (groupDirection !== undefined) lines.push(`            direction: ${groupDirection}`);
    }
    lines.push('---', '', RELEASE_BODY);
    return lines.join('\n');
}

interface Laid {
    layout: DocumentLayout;
    id: (label: string) => number;
    rect: (label: string) => Rect;
    underlineY: (id: number) => number;
}

function lay(source: string): Laid {
    const parsed = parseDocument(source);
    const model = buildModel(parsed.nodes, parsed.frontmatter, source);
    expect(model.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
    const input: LayoutInput = {
        name: 'layout-direction',
        nodes: parsed.nodes.map((node) => ({
            id: node.id,
            label: node.refText,
            width: [...node.refText].length * 8 + 16,
            height: 20 + (node.html.match(/\n/g)?.length ?? 0) * 14,
            groups: node.groups,
        })),
        treeEdges: parsed.nodes.flatMap((node) => (node.parent === null ? [] : [{ source: node.parent, target: node.id }])),
        relations: model.relations,
        suppressRootLine: model.suppressRootLine,
        folded: [],
    };
    const layout = layoutDocument(input, model, model.direction === undefined ? {} : { direction: model.direction });
    const id = (label: string): number => {
        const found = parsed.nodes.filter((node) => node.refText === label);
        expect(found, `「${label}」のノードがちょうど 1 つ`).toHaveLength(1);
        return found[0]!.id;
    };
    const depthOf = new Map(parsed.nodes.map((node) => [node.id, node.depth]));
    return {
        layout,
        id,
        rect: (label) => layout.rects.get(id(label))!,
        // 下線の高さ: 矩形の下の辺 + そのノードの深さの線の太さ / 2 (Rust の線の端の式と同じ)
        underlineY: (node) => {
            const rect = layout.rects.get(node)!;
            return rect.y + rect.height + LAYOUT_DEFAULTS.lineWidth(depthOf.get(node)!) / 2;
        },
    };
}

function expectPoint(actual: [number, number], expected: [number, number], what: string): void {
    expect(Math.abs(actual[0] - expected[0]), `${what}: x ${actual[0]} と ${expected[0]}`).toBeLessThanOrEqual(TOL);
    expect(Math.abs(actual[1] - expected[1]), `${what}: y ${actual[1]} と ${expected[1]}`).toBeLessThanOrEqual(TOL);
}

describe('線の端と集約の経路、TS へ渡す値 (15.5)', () => {
    it('(15.5) layoutDocument の結果の nodeDirections は Map、aggregates は配列 (release-lr-tb-c.md)', () => {
        const laid = lay(release('LR', 'TB', true));
        const { nodeDirections, aggregates } = laid.layout;
        expect(nodeDirections).toBeInstanceOf(Map);
        expect(Array.isArray(aggregates)).toBe(true);
        expect(aggregates).toHaveLength(3);
        // nodeDirections にないノードは LR として読む (design.md 3.6)
        expect(nodeDirections.get(laid.id('画面設計'))).toBe('TB');
        expect(nodeDirections.get(laid.id('要件定義')) ?? 'LR').toBe('LR');
        for (const aggregate of aggregates) {
            expect(aggregate.key).toMatch(/^aggregate:\d+>\d+$/);
            expect(aggregate.key.endsWith(`>${aggregate.target}`)).toBe(true);
            expect(aggregate.sources.length).toBeGreaterThanOrEqual(2);
            expect(aggregate.edges).toHaveLength(aggregate.sources.length);
            expect(typeof aggregate.commonParent).toBe('number');
            expect([aggregate.inner, aggregate.outer]).toEqual(['TB', 'LR']);
            expect(aggregate.point).toHaveLength(2);
            expect(aggregate.route).toHaveLength(4);
            expectPoint(aggregate.route[0]!, aggregate.point, `${aggregate.key}: route の始めは集約点`);
        }
    });

    it('(15.5) release-tb.md: TB の線は始点の下線の中央から終点の上の辺の中央へ', () => {
        const laid = lay(release('TB', undefined, false));
        const [s, t] = [laid.id('要件定義'), laid.id('設計')];
        const edges = laid.layout.edges.filter((placed) => placed.edge.source === s && placed.edge.target === t);
        expect(edges).toHaveLength(1);
        const placed = edges[0]!;
        expect(placed.direction).toBe('TB');
        expect(placed.aggregate).toBeUndefined();
        const source = laid.rect('要件定義');
        const target = laid.rect('設計');
        expectPoint(placed.source, [source.x + source.width / 2, laid.underlineY(s)], 'source は下線の中央');
        expectPoint(placed.target, [target.x + target.width / 2, target.y], 'target は上の辺の中央');
    });

    it('(15.5) release-tb-lr.md: 枠の中の LR の線は下線の右端から下線の左端へ (今の式)', () => {
        const laid = lay(release('TB', 'LR', false));
        const [s, t] = [laid.id('設計'), laid.id('画面設計')];
        const placed = laid.layout.edges.find((item) => item.edge.source === s && item.edge.target === t)!;
        expect(placed.direction).toBe('LR');
        const source = laid.rect('設計');
        const target = laid.rect('画面設計');
        expectPoint(placed.source, [source.x + source.width, laid.underlineY(s)], 'source は下線の右端');
        expectPoint(placed.target, [target.x, laid.underlineY(t)], 'target は下線の左端');
    });

    it('(15.5) 集約した線: aggregate は集約の添字、points は [source, 集約点, route の 2 点目以降]、target は route の最後', () => {
        for (const [name, direction, groupDirection, count] of [
            ['release-tb-c.md (C-6)', 'TB', undefined, 3],
            ['release-tb-lr-c.md (C-7)', 'TB', 'LR', 5],
            ['release-lr-tb-c.md (C-8)', 'LR', 'TB', 5],
        ] as const) {
            const { layout } = lay(release(direction, groupDirection, true));
            expect(layout.aggregates, name).toHaveLength(3);
            let aggregated = 0;
            layout.edges.forEach((placed, index) => {
                if (placed.aggregate === undefined) {
                    expect(placed.points, `${name}: 集約しない線に points はない`).toBeUndefined();
                    return;
                }
                aggregated += 1;
                const aggregate = layout.aggregates[placed.aggregate]!;
                expect(aggregate.edges, name).toContain(index);
                expect(placed.direction, `${name}: 集約した線の向きは inner`).toBe(aggregate.inner);
                const points = placed.points!;
                expect(points, name).toHaveLength(count);
                expectPoint(points[0]!, placed.source, `${name}: points の始めは source`);
                expectPoint(points[1]!, aggregate.point, `${name}: points の 2 点目は集約点`);
                aggregate.route.forEach((point, k) => expectPoint(points[k + 1]!, point, `${name}: points[${k + 1}] は route[${k}]`));
                expectPoint(placed.target, aggregate.route[aggregate.route.length - 1]!, `${name}: target は route の最後`);
            });
            // 元の項目から集約点までの線は 2 + 6 + 2 本
            expect(aggregated, name).toBe(10);
        }
    });

    it('(15.5) room は集約点を置く枠にだけあり、TB の集約では下、LR の集約では右', () => {
        for (const [name, direction, groupDirection, side] of [
            ['release-tb-c.md', 'TB', undefined, 'bottom'],
            ['release-tb-lr-c.md', 'TB', 'LR', 'right'],
        ] as const) {
            const { layout } = lay(release(direction, groupDirection, true));
            const withRoom = layout.frames.filter((frame) => frame.room !== undefined);
            expect(withRoom.map((frame) => frame.group.id).sort(), name).toEqual(['build', 'design', 'qa']);
            for (const frame of withRoom) {
                const room = frame.room!;
                expect(room[side] ?? 0, `${name}: ${frame.group.id} の room は ${side}`).toBeGreaterThan(0);
                expect(room[side === 'bottom' ? 'right' : 'bottom'] ?? 0, `${name}: 足さない側は 0 (欄を省く)`).toBe(0);
            }
            for (const aggregate of layout.aggregates) {
                const outline = layout.frames[aggregate.frame!]!.outline!;
                const [x, y] = aggregate.point;
                expect(x >= outline.x - TOL && x <= outline.x + outline.width + TOL && y >= outline.y - TOL && y <= outline.y + outline.height + TOL, `${name}: ${aggregate.key} の集約点は枠の中`).toBe(true);
            }
        }
        const { layout } = lay(release('TB', 'LR', false));
        expect(layout.frames.every((frame) => !('room' in frame)), '集約のない図の枠に room の欄はない').toBe(true);
        expect(layout.aggregates).toEqual([]);
    });

    it('(15.5) direction を書かない図: nodeDirections は空の Map、aggregates は空、線と枠に新しい欄がない', () => {
        // join の形 (集約の組ができる) は direction を書かなくても向きつきの経路に入る (作った図を見る 18/18。deviations.md の F11-09)
        const joined = lay(release(undefined, undefined, true)).layout;
        expect(joined.nodeDirections.size).toBeGreaterThan(0);
        expect(joined.aggregates.length).toBe(3);
        for (const joins of [false]) {
            const { layout } = lay(release(undefined, undefined, joins));
            expect(layout.nodeDirections).toBeInstanceOf(Map);
            expect(layout.nodeDirections.size).toBe(0);
            expect(layout.aggregates).toEqual([]);
            expect(layout.frames.length).toBeGreaterThan(0);
            for (const placed of layout.edges) {
                expect('direction' in placed, 'PlacedEdge に direction の欄がない').toBe(false);
                expect('aggregate' in placed, 'PlacedEdge に aggregate の欄がない').toBe(false);
            }
            for (const frame of layout.frames) expect('room' in frame, '枠に room の欄がない').toBe(false);
        }
    });
});
