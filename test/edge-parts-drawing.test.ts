// 線を描く部品: 描く順、重なった所を描く線の選び方、線の文字を置く点、線を囲む範囲
import { describe, expect, test } from 'vitest';
import { boundsOf } from '../src/layout/layout';
import { placeBadge } from '../src/view/edges/badges';
import { drawRoutes, roomOf, type DrawnRoute, type DrawnRoutes } from '../src/view/edges/drawn';
import { aloneOf } from '../src/view/edges/shares';
import { drawingOrder, type DrawnItem, type OrderedLine } from '../src/view/edges/order';
import { casingDashes, linePaints, plainDashes, shownPoints, type LineLook, type PaintedPart } from '../src/view/edges/owners';
import type { Point } from '../src/view/edges/polyline';
import type { Route, Routes } from '../src/view/edges/routes';

const namesOf = (items: readonly DrawnItem[]): string => items.map((item) => ('line' in item ? item.line : `幹${item.trunk}`)).join(' ');
// まとまりの番号は、線の出るノードの番号と同じにしておく。まとまりのない線は、どのノードよりあと
const tree = (key: string, bundle: number, width = 1.75): OrderedLine => ({ key, source: bundle, isTree: true, width, bundle });
const arrow = (key: string, bundle: number | undefined, width = 1.6): OrderedLine => ({ key, source: bundle ?? 100, isTree: false, width, bundle });

describe('描く順', () => {
    test('ツリーの線だけのまとまりを先に描き、矢印のあるまとまりを上に重ねる', () => {
        expect(namesOf(drawingOrder([arrow('a', 1), tree('t1', 2), tree('t2', 2)]))).toBe('t1 t2 幹2 a');
    });
    test('同じまとまりでは、太いほうが上に来る。同じ太さなら矢印が上', () => {
        expect(namesOf(drawingOrder([tree('t', 1, 1.75), arrow('a', 1, 1.6)]))).toBe('a t 幹1');
        expect(namesOf(drawingOrder([tree('t', 1, 1.375), arrow('a', 1, 1.6)]))).toBe('t 幹1 a');
        expect(namesOf(drawingOrder([tree('t', 1, 1.6), arrow('a', 1, 1.6)]))).toBe('t 幹1 a');
    });
    test('まとまりの中は渡した順、まとまりどうしは線の出るノードの順', () => {
        expect(namesOf(drawingOrder([arrow('d', 3), arrow('a', 1), arrow('c', 3), arrow('b', 1)]))).toBe('a b d c');
    });
    test('枝を閉じてツリーの線がなくなっても、残った線の順は変わらない', () => {
        const [children, first, second] = [tree('t', 2), arrow('a', 2), arrow('b', 1)];
        const relations = drawingOrder([children, second, first]).filter((item) => 'line' in item && item.line !== 't');
        expect(namesOf(relations)).toBe(namesOf(drawingOrder([second, first])));
    });
    test('道筋のない線は、1 本ずつ別のまとまりとして並ぶ', () => {
        expect(namesOf(drawingOrder([arrow('x', undefined), tree('t', 1), arrow('y', undefined)]))).toBe('t 幹1 x y');
    });
    test('どの線も 1 回だけ、幹はツリーの線のあるまとまりに 1 つ', () => {
        const lines = [tree('t1', 1), arrow('a1', 1), tree('t2', 2), arrow('a2', 3), tree('t3', 1)];
        const items = drawingOrder(lines);
        expect(items.flatMap((item) => ('line' in item ? [item.line] : [])).sort()).toEqual(lines.map(({ key }) => key).sort());
        expect(items.flatMap((item) => ('trunk' in item ? [item.trunk] : [])).sort()).toEqual([1, 2]);
    });
});

// 点の列から、まとまり 1 つの線を作る
function drawnOf(entries: ReadonlyArray<{ key: string; points: Point[]; split?: Route['split']; role?: Route['role'] }>): Map<string, DrawnRoute> {
    const routes = entries.map(({ role = 'relation', ...entry }) => ({ ...entry, role, bundle: 0 }) as Route);
    const all: Routes = { lines: new Map(routes.map((route) => [route.key, route])), ghosts: new Map(), joins: new Map(), extras: new Map(), hubs: [], bundles: new Map([[0, routes]]), labelShifts: [] };
    return drawRoutes(all).lines;
}
const lookOf = (line: DrawnRoute | undefined, more: Partial<LineLook> = {}): LineLook => {
    if (!line) throw new Error('線がない');
    return { line, opacity: 0.15, width: 1.6, isSelected: false, isMarked: false, isWhole: false, isAside: false, hasCasing: false, arrow: 'arrow', ...more };
};
const lineParts = (looks: readonly LineLook[]): PaintedPart[] => looks.map((look) => ({ look, part: 'line' }));

// (0,0) から (100,0) まで重なり、上と下へ分かれる 2 本
const FORKED = [
    { key: 'up', points: [[0, 0], [100, 0], [100, -50], [200, -50]] as Point[] },
    { key: 'down', points: [[0, 0], [100, 0], [100, 50], [200, 50]] as Point[] },
];

describe('重なった所を描く線', () => {
    test('どの線も同じ濃さの図では、線は全部を描く', () => {
        const lines = drawnOf(FORKED);
        const paints = linePaints(lineParts([...lines.values()].map((line) => lookOf(line, { opacity: 1 }))), false);
        expect([...paints.values()].map(({ dashes }) => dashes)).toEqual([null, null]);
        expect([...paints.values()].every(({ showsArrow }) => showsArrow)).toBe(true);
    });
    test('薄くした図では、選んだ線が始点から途切れず、もう 1 本は分かれた先だけを描く', () => {
        const lines = drawnOf(FORKED);
        const selected = lookOf(lines.get('down'), { opacity: 1, width: 3, isSelected: true });
        for (const looks of [[lookOf(lines.get('up')), selected], [selected, lookOf(lines.get('up'))]]) {
            const paints = linePaints(lineParts(looks), true);
            expect(paints.get('down')?.dashes).toBeNull();
            const dashes = paints.get('up')?.dashes?.split(/[\s,]+/).map(Number) ?? [];
            // 角の丸めの始まり (94) までは描かない
            expect(dashes[0]).toBe(0);
            expect(dashes[1]).toBeCloseTo(94, 1);
        }
    });
    test('差分の印のある線は、選んだ線よりも先に場所を取る', () => {
        const lines = drawnOf(FORKED);
        const paints = linePaints(lineParts([lookOf(lines.get('up'), { isMarked: true, opacity: 0.4 }), lookOf(lines.get('down'), { isSelected: true, opacity: 1 })]), true);
        expect(paints.get('up')?.dashes).toBeNull();
        expect(paints.get('down')?.dashes).not.toBeNull();
    });
    test('1 本だけ見た目を変えた線は、選んだ線や印のある線よりも先に、始点から行き先までの全部を描く', () => {
        const lines = drawnOf(FORKED);
        for (const more of [{ isSelected: true, opacity: 1, width: 3 }, { isMarked: true, opacity: 1 }]) {
            const paints = linePaints(lineParts([lookOf(lines.get('up'), { isWhole: true }), lookOf(lines.get('down'), more)]), true);
            expect(paints.get('up')?.dashes).toBeNull();
            expect(paints.get('down')?.dashes?.startsWith('0')).toBe(true);
        }
    });
    test('1 本だけ見た目を変えたツリーの線は、親の色の側も線のほうで描く。兄弟の幹はその所を描かない', () => {
        const trees = drawnOf([
            { key: 'a', role: 'tree', points: [[0, 0], [100, 0], [100, 50], [112, 50]], split: { segment: 1, length: 44 } },
            { key: 'b', role: 'tree', points: [[0, 0], [100, 0], [100, 90], [112, 90]], split: { segment: 1, length: 84 } },
        ]);
        const looks = [lookOf(trees.get('a'), { isWhole: true, arrow: null }), lookOf(trees.get('b'), { arrow: null })];
        const paints = linePaints([...lineParts(looks), ...looks.map((look): PaintedPart => ({ look, part: 'trunk' }))], true);
        expect(paints.get('a')).toMatchObject({ dashes: null, trunk: [] });
        // b の幹は、a が子へ曲がり始める所から先だけ
        const [low, high] = paints.get('b')?.trunk[0] ?? [0, 0];
        expect(paints.get('b')?.trunk).toHaveLength(1);
        expect(low).toBeGreaterThan(100);
        expect(high).toBe(trees.get('b')?.until);
    });
    test('上に別の線を描いている線は、ほかの線の場所を取らない', () => {
        const lines = drawnOf(FORKED);
        const paints = linePaints(lineParts([lookOf(lines.get('up'), { isAside: true, opacity: 1 }), lookOf(lines.get('down'))]), true);
        expect(paints.get('down')?.dashes).toBeNull();
    });
    test('同じ所へ着く矢じりは、いちばん目立つ 1 つだけを見せる', () => {
        const joined = drawnOf([
            { key: 'a', points: [[0, 0], [50, 0], [50, 30], [100, 30]] },
            { key: 'b', points: [[0, 60], [50, 60], [50, 30], [100, 30]] },
        ]);
        const paints = linePaints(lineParts([lookOf(joined.get('a'), { isSelected: true, opacity: 1 }), lookOf(joined.get('b'))]), true);
        expect([paints.get('a')?.showsArrow, paints.get('b')?.showsArrow]).toEqual([true, false]);
        const other = linePaints(lineParts([lookOf(joined.get('a'), { arrow: 'red' }), lookOf(joined.get('b'), { arrow: 'blue' })]), true);
        expect([other.get('a')?.showsArrow, other.get('b')?.showsArrow]).toEqual([true, true]);
    });
    test('縁取りは、重なった所では先に描く線だけに付き、分かれる所から 12 離れる', () => {
        const lines = drawnOf(FORKED);
        const paints = linePaints(lineParts([...lines.values()].map((line) => lookOf(line, { opacity: 1, hasCasing: true }))), false);
        expect(paints.get('up')?.casingDashes).toBeNull();
        const dashes = paints.get('down')?.casingDashes?.split(/[\s,]+/).map(Number) ?? [];
        expect(dashes[0]).toBe(0);
        expect(dashes[1]).toBeCloseTo(94 + 12, 1);
    });
    test('縁取りは、ツリーの線と重なる所には付かない。関係の線がそこを描く薄い図でも同じ', () => {
        const lines = drawnOf([
            { key: 't', role: 'tree', points: [[0, 0], [100, 0], [100, -50], [112, -50]], split: { segment: 1, length: 44 } },
            { key: 'r', points: [[0, 0], [100, 0], [100, 50], [180, 50]] },
        ]);
        const tree = lookOf(lines.get('t'), { arrow: null, width: 1 });
        const relation = lookOf(lines.get('r'), { hasCasing: true });
        for (const isShaded of [false, true]) {
            const paints = linePaints([{ look: tree, part: 'line' }, { look: tree, part: 'trunk' }, { look: relation, part: 'line' }], isShaded);
            const dashes = paints.get('r')?.casingDashes?.split(/[\s,]+/).map(Number) ?? [];
            expect(dashes[0]).toBe(0);
            expect(dashes[1]).toBeCloseTo(94 + 12, 1);
            if (isShaded) expect(paints.get('r')?.dashes).toBeNull();
        }
    });
    test('ほかの線に触れているだけの所では、縁取りを離さない', () => {
        // 縦の線の終わり (0.02px) だけが、先に描く横の線の上にある
        const lines = drawnOf([
            { key: 'first', points: [[100, 60], [100, -20]] },
            { key: 'second', points: [[0, 0], [0, 40], [100, 40], [100, 39.98]] },
        ]);
        const parts = lineParts([...lines.values()].map((line) => lookOf(line, { opacity: 1, hasCasing: true })));
        expect(casingDashes(parts).get('second')).toBeNull();
    });
    test('上と下から集約点へ来る線は、どちらも終わりまで縁取りが付く', () => {
        // 座標は、長さの足し算の誤差で、点で触れるだけの所が 1e-14 ほど重なって計算される組
        const lines = drawnOf([
            { key: 'above', points: [[79, 25.875], [108.5, 25.875], [108.5, -9.859375], [329, -9.859375], [329, 16.0625]] },
            { key: 'below', points: [[239, 41.421875], [329, 41.421875], [329, 16.0625]] },
        ]);
        const paints = linePaints(lineParts([...lines.values()].map((line) => lookOf(line, { opacity: 1, hasCasing: true }))), false);
        expect([paints.get('above')?.casingDashes, paints.get('below')?.casingDashes]).toEqual([null, null]);
    });
    test('線の見た目が全部同じ図での破線は、だれが描くかを調べなくても決まる', () => {
        const lines = drawnOf([
            { key: 'a', role: 'tree', points: [[0, 0], [100, 0], [100, 50], [112, 50]], split: { segment: 1, length: 44 } },
            { key: 'b', role: 'tree', points: [[0, 0], [12, 0]], split: { segment: 0, length: 12 } },
            { key: 'c', points: [[0, 0], [100, 0], [100, 90], [112, 90]] },
        ]);
        const looks = [...lines.values()].map((line) => lookOf(line, { opacity: 1, arrow: null }));
        const paints = linePaints([...lineParts(looks), ...looks.slice(0, 2).map((look): PaintedPart => ({ look, part: 'trunk' }))], false);
        for (const [key, line] of lines) expect([key, plainDashes(line)]).toEqual([key, paints.get(key)?.dashes]);
    });
    test('ツリーの線は、親の色の側と子の色の側に分かれ、合わせると全部になる', () => {
        const lines = drawnOf([{ key: 't', role: 'tree', points: [[0, 0], [100, 0], [100, 50], [112, 50]], split: { segment: 1, length: 44 } }]);
        const look = lookOf(lines.get('t'), { opacity: 1, arrow: null });
        const paint = linePaints([{ look, part: 'line' }, { look, part: 'trunk' }], true).get('t');
        const until = lines.get('t')?.until ?? 0;
        expect(until).toBeGreaterThan(100);
        expect(paint?.trunk).toEqual([[0, until]]);
        expect(paint?.dashes?.split(/[\s,]+/).map(Number)[1]).toBeCloseTo(until, 1);
    });
    test('重なった丸は 1 つだけを見せる。選んだもの、濃いものが先で、増えたものは後', () => {
        const point = (key: string, more = {}) => ({ key, place: '10,20', isAdded: false, isSelected: false, opacity: 1, ...more });
        expect([...shownPoints([point('a'), point('b', { opacity: 0.2 })])]).toEqual(['a']);
        expect([...shownPoints([point('a', { isSelected: true, opacity: 0.2 }), point('b')])]).toEqual(['a']);
        expect([...shownPoints([point('a', { opacity: 0.2 }), point('b', { isAdded: true, isSelected: true })])]).toEqual(['a']);
        expect([...shownPoints([point('a'), { ...point('b'), place: '10,40' }])]).toEqual(['a', 'b']);
    });
});

describe('止まったときの形の使い回し', () => {
    const route = (key: string, bundle: number, points: Point[]): Route => ({ key, bundle, points, role: 'relation', split: null }) as unknown as Route;
    const routesOf = (routes: readonly Route[], shifts?: ReadonlyMap<number, Point>): Routes => {
        const bundles = new Map<number, Route[]>();
        for (const one of routes) bundles.set(one.bundle, [...(bundles.get(one.bundle) ?? []), one]);
        return { lines: new Map(routes.map((one) => [one.key, one])), ghosts: new Map(), joins: new Map(), extras: new Map(), hubs: [], bundles, labelShifts: [], ...(shifts ? { shifts } : {}) };
    };
    const [a, b] = [route('a', 0, [[0, 0], [40, 0], [40, 50]]), route('b', 1, [[0, 90], [40, 90], [40, 95], [80, 95]])];
    const settled = drawRoutes(routesOf([a, b]));
    const dOf = ({ lines }: DrawnRoutes, key: string): string | undefined => lines.get(key)?.drawn.d;

    test('動いていないまとまりは、同じ形をそのまま返す。平行に動いたまとまりは、作り直したときと同じ形になる', () => {
        const moved = route('b', 1, b.points.map(([x, y]): Point => [x + 3, y - 7]));
        const now = drawRoutes(routesOf([a, moved], new Map<number, Point>([[0, [0, 0]], [1, [3, -7]]])), settled);
        expect(now.lines.get('a')).toBe(settled.lines.get('a'));
        expect(now.lines.get('b')?.route).toBe(moved);
        expect(dOf(now, 'b')).toBe(dOf(drawRoutes(routesOf([a, moved])), 'b'));
        expect(dOf(now, 'b')).not.toBe(dOf(settled, 'b'));
    });

    test('形の変わったまとまりと、線の数の違うまとまりは作り直す', () => {
        const bent = route('b', 1, [[0, 90], [60, 90], [60, 95], [80, 95]]);
        expect(dOf(drawRoutes(routesOf([a, bent], new Map([[0, [0, 0]]])), settled), 'b')).toBe(dOf(drawRoutes(routesOf([bent])), 'b'));
        const more = route('c', 0, [[0, 0], [40, 0], [40, -50]]);
        expect(drawRoutes(routesOf([a, more], new Map([[0, [0, 0]]])), settled).bundles.get(0)).toHaveLength(2);
    });
});

describe('線の文字と、線を囲む範囲', () => {
    const SIZE = { width: 16, height: 12 };
    // 何もじゃまがないときの、文字の下の真ん中
    const badgePointOf = ({ route, drawn }: DrawnRoute, mates: readonly DrawnRoute[]): Point => {
        const alone = aloneOf(route.key, mates.map((mate) => ({ key: mate.route.key, drawn: mate.drawn })));
        const spot = placeBadge({ own: drawn, alone, size: SIZE, texts: [], lines: mates.filter((mate) => mate.route !== route).map((mate) => mate.drawn), frames: [], taken: [] });
        return spot ? [spot.x + SIZE.width / 2, spot.y + SIZE.height] : [NaN, NaN];
    };
    test('文字は、ほかの線と重ならないいちばん長い直線の真ん中の、4 上に置く', () => {
        const lines = drawnOf([
            { key: 'long', points: [[0, 0], [100, 0], [100, 40], [400, 40]] },
            { key: 'other', points: [[0, 0], [100, 0], [100, -40], [400, -40]] },
        ]);
        const line = lines.get('long') as DrawnRoute;
        // 角の丸め 6 のあとから、行き先まで
        expect(badgePointOf(line, [...lines.values()])).toEqual([(106 + 400) / 2, 36]);
    });
    test('全部が重なる線では、いちばん長い直線の真ん中', () => {
        const points: Point[] = [[0, 0], [100, 0]];
        const lines = drawnOf([{ key: 'a', points }, { key: 'b', points }]);
        expect(badgePointOf(lines.get('a') as DrawnRoute, [...lines.values()])).toEqual([50, -4]);
    });
    test('範囲は、線の点の全部に余白を足したもの。線がなければ null', () => {
        const route = { key: 'a', points: [[10, 20], [110, 20], [110, -30]] } as unknown as Route;
        expect(roomOf({ lines: new Map([['a', route]]), ghosts: new Map(), joins: new Map(), extras: new Map() }, 5)).toEqual({ x: 5, y: -35, width: 110, height: 60 });
        expect(roomOf({ lines: new Map(), ghosts: new Map(), joins: new Map(), extras: new Map() }, 5)).toBeNull();
    });
    // 関数の引数に並べられる数には、ブラウザごとの限りがある
    test('点が 30 万個あっても、線とノードの範囲を求める', () => {
        const count = 300_000;
        const route = { key: 'a', points: Array.from({ length: count }, (_, index) => [index, -index]) } as unknown as Route;
        expect(roomOf({ lines: new Map([['a', route]]), ghosts: new Map(), joins: new Map(), extras: new Map() }, 0)).toEqual({ x: 0, y: 1 - count, width: count - 1, height: count - 1 });
        expect(boundsOf(Array.from({ length: count }, (_, index) => ({ x: index, y: 0, width: 2, height: 3 })))).toEqual({ x: 0, y: 0, width: count + 1, height: 3 });
    });
});
