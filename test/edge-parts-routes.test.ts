// 線を描く部品: 道筋の計算の結果を線のキーで引く形、集約点の前と後での分け方、動きの間の伸び縮み
import { describe, expect, test } from 'vitest';
import type { PlacedAggregate, PlacedEdge, Rect } from '../src/layout/layout';
import type { VisibleEdge } from '../src/layout/project';
import { cleaned, rounded, roundedTogether, type Point } from '../src/view/edges/polyline';
import { drawnRoutesOf, type Anchor, type AnchorOn, type LineRouting, type PointAnchors, type RoutedLine, type Route, type Routes, type Side } from '../src/view/edges/routes';
import { axesOf, shiftsBetween, stretched, stretchedRoutes, stretchedSplit, withBend, withBends, withHubShifts, type ShiftOf } from '../src/view/edges/stretch';
import { changeAt } from '../src/view/edges/trunk-path';
import { pointAlong, randomFrom, slantedIn } from './edge-parts-common';

const node = (id: number, side: Side): Anchor => ({ on: { node: id }, side });
const frame = (group: number, member: number, side: Side): Anchor => ({ on: { frame: { group, member } }, side });
const LEAVE = (id: number): PointAnchors => [node(id, 'right'), node(id, 'bottom')];
const ENTER = (id: number): PointAnchors => [node(id, 'left'), node(id, 'bottom')];
const ENTER_TITLE = (id: number): PointAnchors => [node(id, 'left'), node(id, 'title')];

// 1 → 2、3、4 (3 はまっすぐ届く)。2、3、4 は合流して 5 と 6 へ行く (3 はまっすぐ集約点に入る)。
// 5 → 6 の戻らない矢印 (まっすぐ)、6 → 1 の戻る線、差分で消えた線 2 → 5、残像 -7 への線
const RECTS = new Map<number, Rect>([
    [1, { x: 0, y: 80, width: 100, height: 20 }],
    [2, { x: 152, y: 0, width: 100, height: 20 }],
    [3, { x: 152, y: 80, width: 100, height: 20 }],
    [4, { x: 152, y: 160, width: 60, height: 20 }],
    [5, { x: 332, y: 30, width: 90, height: 20 }],
    [6, { x: 474, y: 30, width: 90, height: 20 }],
    [-7, { x: 152, y: 240, width: 80, height: 20 }],
]);
const FRAME: Rect = { x: 144, y: -8, width: 116, height: 208 };
const HUB: Point = [292, 100];

const line = (edge: number | undefined, points: Point[], anchors: Array<Anchor | null>, startAnchors: PointAnchors, endAnchors: PointAnchors, more: Partial<RoutedLine> = {}): RoutedLine => ({
    edge,
    points,
    anchors,
    startAnchors,
    endAnchors,
    bundle: 0,
    ...more,
});
const LEFT_OF_CHILDREN = node(2, 'left');
const onJoin: Anchor = { on: { join: 0 }, side: 'middle' };
const intoJoin = (edge: number, source: number, from: Point, target: 5 | 6): RoutedLine => {
    const straight = from[1] === HUB[1];
    const before: Point[] = straight ? [from, HUB] : [from, [HUB[0], from[1]], HUB];
    const entry: Point = target === 5 ? [332, 40] : [474, 40];
    const after: Point[] = [[HUB[0], 40], entry];
    return line(
        edge,
        [...before, ...after],
        [node(source, 'bottom'), ...(straight ? [] : [onJoin]), onJoin, node(target, 'title')],
        LEAVE(source),
        ENTER_TITLE(target),
        { bundle: 1, joinAt: before.length - 1 },
    );
};
const EDGES: Array<[VisibleEdge['kind'], number, number]> = [
    ['tree', 1, 2],
    ['tree', 1, 3],
    ['tree', 1, 4],
    ['join', 2, 5],
    ['join', 3, 5],
    ['join', 4, 5],
    ['join', 2, 6],
    ['chain', 5, 6],
    ['chain', 6, 1],
];
const ROUTING: LineRouting = {
    lines: [
        line(0, [[100, 100], [140, 100], [140, 20], [152, 20]], [node(1, 'bottom'), LEFT_OF_CHILDREN, node(2, 'bottom')], LEAVE(1), ENTER(2), { split: { segment: 1, length: 74 } }),
        line(1, [[100, 100], [152, 100]], [node(1, 'bottom')], LEAVE(1), ENTER(3), { split: { segment: 0, length: 40 } }),
        line(2, [[100, 100], [140, 100], [140, 180], [152, 180]], [node(1, 'bottom'), LEFT_OF_CHILDREN, node(4, 'bottom')], LEAVE(1), ENTER(4), { split: { segment: 1, length: 74 } }),
        intoJoin(3, 2, [252, 20], 5),
        intoJoin(4, 3, [252, 100], 5),
        intoJoin(5, 4, [212, 180], 5),
        intoJoin(6, 2, [252, 20], 6),
        line(7, [[422, 40], [474, 40]], [node(5, 'title')], [node(5, 'right'), node(5, 'title')], ENTER_TITLE(6), { bundle: 2 }),
        // 6 の右から出て、枠の下を回り、1 の左から入る
        line(8, [[564, 50], [576, 50], [576, 220], [-20, 220], [-20, 90], [0, 90]], [node(6, 'bottom'), node(6, 'right'), frame(0, 2, 'bottom'), null, node(1, 'title')], LEAVE(6), ENTER_TITLE(1), { bundle: 3 }),
        line(undefined, [[100, 100], [140, 100], [140, 250], [152, 250]], [node(1, 'bottom'), LEFT_OF_CHILDREN, node(-7, 'middle')], LEAVE(1), [node(-7, 'left'), node(-7, 'middle')], { ghost: 0, split: { segment: 1, length: 144 } }),
        line(undefined, [[252, 20], [320, 20], [320, 40], [332, 40]], [node(2, 'bottom'), null, node(5, 'title')], LEAVE(2), ENTER_TITLE(5), { extra: 0, bundle: 1 }),
    ],
    joins: [{ point: HUB, xAnchor: node(5, 'left'), yAnchor: node(3, 'bottom'), linesIn: [3, 4, 5, 6], linesOut: [3, 6], aggregates: [0, 1] }],
    labelShifts: [{ group: 0, member: 2, dx: 20 }],
};
const placed = ([kind, source, target]: (typeof EDGES)[number]): PlacedEdge => ({ edge: { kind, source, target } }) as PlacedEdge;
const PLACED = EDGES.map(placed);
const MORE = { ghostEdges: [placed(['tree', 1, -7])], extraLines: [{ key: 'removed:2>5' }] };
const aggregate = (target: number): PlacedAggregate => ({ key: `aggregate:9>${target}`, target, inner: 'LR', outer: 'LR' }) as PlacedAggregate;
const routesNow = (): Routes => drawnRoutesOf(ROUTING, { edges: PLACED, aggregates: [aggregate(5), aggregate(6)], ...MORE });

// 横と縦を入れ替えた、上から下の図
const FLIPPED_SIDES: Record<Side, Side> = { left: 'top', right: 'bottom', top: 'left', bottom: 'right', middle: 'middle', title: 'middle' };
const flipAnchor = (anchor: Anchor | null | undefined): Anchor | null => (anchor ? { ...anchor, side: FLIPPED_SIDES[anchor.side] } : null);
const flipPair = ([x, y]: PointAnchors): PointAnchors => [flipAnchor(y), flipAnchor(x)];
const flipPoint = ([x, y]: Point): Point => [y, x];
const flipRect = ({ x, y, width, height }: Rect): Rect => ({ x: y, y: x, width: height, height: width });
const FLIPPED: LineRouting = {
    ...ROUTING,
    lines: ROUTING.lines.map((own) => ({ ...own, points: own.points.map(flipPoint), anchors: own.anchors.map(flipAnchor), startAnchors: flipPair(own.startAnchors), endAnchors: flipPair(own.endAnchors) })),
    joins: ROUTING.joins.map((join) => ({ ...join, point: flipPoint(join.point), xAnchor: flipAnchor(join.yAnchor), yAnchor: flipAnchor(join.xAnchor) })),
};
const downward = (target: number): PlacedAggregate => ({ ...aggregate(target), inner: 'TB', outer: 'TB' });
const flippedRoutes = (): Routes => drawnRoutesOf(FLIPPED, { edges: PLACED, aggregates: [downward(5), downward(6)], ...MORE });
const all = (routes: Routes): Route[] => [...routes.bundles.values()].flat();

describe('道筋の結果を、線のキーで引く形にする', () => {
    const routes = routesNow();

    test('図の線、残像へ入る線、消えた線、集約点から先の線に分ける', () => {
        expect([...routes.lines.keys()]).toEqual(['tree:1>2', 'tree:1>3', 'tree:1>4', 'join:2>5', 'join:3>5', 'join:4>5', 'join:2>6', 'chain:5>6', 'chain:6>1']);
        expect([...routes.ghosts.keys()]).toEqual(['tree:1>-7']);
        expect([...routes.extras.keys()]).toEqual(['removed:2>5']);
        expect([...routes.joins.keys()]).toEqual(['aggregate:9>5', 'aggregate:9>6']);
        expect(routes.labelShifts).toEqual([{ group: 0, member: 2, dx: 20 }]);
    });

    test('合流に入る線は集約点まで、集約点から先は行き先ごとに 1 本', () => {
        expect(routes.lines.get('join:2>5')).toMatchObject({ role: 'into', points: [[252, 20], [292, 20], [292, 100]] });
        expect(routes.lines.get('join:3>5')).toMatchObject({ role: 'into', points: [[252, 100], [292, 100]] });
        expect(routes.joins.get('aggregate:9>5')).toMatchObject({ role: 'out', points: [[292, 100], [292, 40], [332, 40]], endAnchors: ENTER_TITLE(5) });
        expect(routes.joins.get('aggregate:9>6')).toMatchObject({ role: 'out', points: [[292, 100], [292, 40], [474, 40]], endAnchors: ENTER_TITLE(6) });
        for (const route of all(routes)) expect(route.anchors).toHaveLength(route.points.length - 1);
        expect(routes.hubs).toEqual([
            { point: HUB, anchors: [node(5, 'left'), node(3, 'bottom')], inner: 'LR', outer: 'LR', into: ['join:2>5', 'join:3>5', 'join:4>5', 'join:2>6'], out: ['aggregate:9>5', 'aggregate:9>6'] },
        ]);
    });

    test('まとまりごとに、重ねて描く線を引ける', () => {
        expect(routes.bundles.get(0)?.map(({ key }) => key)).toEqual(['tree:1>2', 'tree:1>3', 'tree:1>4', 'tree:1>-7']);
        expect(routes.bundles.get(1)?.map(({ key }) => key)).toEqual(['join:2>5', 'join:3>5', 'join:4>5', 'join:2>6', 'aggregate:9>5', 'aggregate:9>6', 'removed:2>5']);
    });

    test('集約を渡さなければ、合流に入る線も集めずに、1 本ずつ行き先まで描く', () => {
        const apart = drawnRoutesOf(ROUTING, { edges: PLACED, aggregates: [] });
        expect(apart.joins.size).toBe(0);
        expect(apart.lines.get('join:2>5')).toMatchObject({ role: 'relation', points: [[252, 20], [292, 20], [292, 100], [292, 40], [332, 40]], endAnchors: ENTER_TITLE(5) });
        expect(apart.lines.get('chain:5>6')).toEqual(routes.lines.get('chain:5>6'));
    });

    test('番号の合わない線は落とす。残りの線は変わらない', () => {
        const some = drawnRoutesOf(ROUTING, { edges: PLACED.slice(0, 3), aggregates: [] });
        expect([...some.lines.keys()]).toEqual(['tree:1>2', 'tree:1>3', 'tree:1>4']);
        expect(some.extras.size + some.joins.size).toBe(0);
    });
});

describe('曲がらない線に、長さ 0 の線分を足す', () => {
    const plain = routesNow();
    const bent = withBends(plain);

    test('描く線の形は変わらない', () => {
        for (const [index, route] of all(bent).entries()) {
            const before = all(plain)[index] as Route;
            expect(cleaned(route.points)).toEqual(before.points);
            expect(rounded(route.points).d).toBe(rounded(before.points).d);
            expect(route.anchors).toHaveLength(route.points.length - 1);
            // 横と縦が交互に並ぶ
            const axes = axesOf(route.points);
            expect(axes.length).toBeGreaterThan(1);
            axes.slice(1).forEach((axis, at) => expect(axis).not.toBe(axes[at]));
        }
    });

    test('ツリーの線では色が変わる所。兄弟の分かれ目の線と同じ物と動く', () => {
        const route = bent.lines.get('tree:1>3') as Route;
        expect(route.points).toEqual([[100, 100], [140, 100], [140, 100], [152, 100]]);
        expect(route.anchors[1]).toEqual(LEFT_OF_CHILDREN);
        expect(route.split).toEqual({ segment: 1, length: 0 });
        // 色が変わる所は動かない
        const [a, b] = [rounded(route.points), rounded((plain.lines.get('tree:1>3') as Route).points)];
        expect(pointAlong(a, changeAt(a, route.split as NonNullable<Route['split']>))).toEqual([140, 100]);
        expect(pointAlong(b, changeAt(b, { segment: 0, length: 40 }))).toEqual([140, 100]);
        // 兄弟がいなければ、行き先の進む向きの辺
        expect(withBend(plain.lines.get('tree:1>3') as Route).anchors[1]).toEqual(node(3, 'left'));
    });

    test('始点から全部が子の色のツリーの線 (子が 1 つ) は、分かれ目がないので、行き先の手前で曲げる。色は始点から子の色のまま', () => {
        const only = withBend({ ...(plain.lines.get('tree:1>3') as Route), split: { segment: 0, length: 0 } });
        expect(only.points).toEqual([[100, 100], [128, 100], [128, 100], [152, 100]]);
        expect(only.anchors[1]).toEqual(node(3, 'left'));
        expect(changeAt(rounded(only.points), only.split as NonNullable<Route['split']>)).toBe(0);
        // 子が親の出口の所から出てくる始めも、親の側へ戻らない
        const near = new Map(RECTS).set(3, { x: 100, y: 90, width: 100, height: 20 });
        const now = stretched(only, shiftsBetween((on) => kept(on, RECTS, FRAME), (on) => kept(on, near, FRAME)));
        expect(now).toEqual([[100, 100], [100, 100], [100, 110], [100, 110]]);
    });

    test('集約に入る線では集約点、集約から出る線では集約点の 12px 先、ほかは行き先の 24px 手前', () => {
        expect(bent.lines.get('join:3>5')?.points).toEqual([[252, 100], [292, 100], [292, 100]]);
        const out: Route = { key: 'o', role: 'out', points: [[0, 0], [80, 0]], anchors: [null], startAnchors: [onJoin, onJoin], endAnchors: ENTER_TITLE(5), split: null, bundle: 9 };
        expect(withBend(out)).toMatchObject({ points: [[0, 0], [12, 0], [12, 0], [80, 0]], anchors: [null, onJoin, null] });
        expect(withBend({ ...out, points: [[0, 0], [20, 0]] }).points[1]).toEqual([10, 0]);
        expect(bent.lines.get('chain:5>6')).toMatchObject({ points: [[422, 40], [450, 40], [450, 40], [474, 40]], anchors: [node(5, 'title'), node(6, 'left'), node(5, 'title')] });
        expect(withBend({ ...out, role: 'relation', points: [[0, 0], [0, 40]] }).points[1]).toEqual([0, 20]);
    });

    test('曲がっている線は変えない', () => {
        expect(bent.lines.get('chain:6>1')?.points).toEqual(plain.lines.get('chain:6>1')?.points);
        expect(bent.lines.get('tree:1>2')).toEqual(plain.lines.get('tree:1>2'));
    });
});

// 矩形の辺を試験の側で読む (部品の計算を使わない)
function edgeOf(rect: Rect, settled: Rect, side: Side, axis: 0 | 1, settledPlace: number): number {
    if (side === 'left') return rect.x;
    if (side === 'right') return rect.x + rect.width;
    if (side === 'bottom') return rect.y + rect.height;
    if (side === 'middle') return axis === 0 ? rect.x + rect.width / 2 : rect.y + rect.height / 2;
    return rect.y + (settledPlace - settled.y);
}

const kept = (on: AnchorOn, nodes: ReadonlyMap<number, Rect>, frameRect: Rect): Rect | undefined => ('node' in on ? nodes.get(on.node) : 'frame' in on ? frameRect : undefined);
const shiftsFor = (routes: Routes, nodes: ReadonlyMap<number, Rect>, frameRect: Rect, settled: ReadonlyMap<number, Rect> = RECTS, settledFrame = FRAME): ShiftOf =>
    withHubShifts(routes, shiftsBetween((on) => kept(on, settled, settledFrame), (on) => kept(on, nodes, frameRect)));

// 終わったあとと逆の向きに進む線分の数。両端そのものが逆になっている軸は数えない (許す見え方)
function reversedIn(route: Route, now: readonly Point[]): number {
    const { points } = route;
    const [first, last, nowFirst, nowLast] = [points[0], points.at(-1), now[0], now.at(-1)] as [Point, Point, Point, Point];
    let count = 0;
    for (const axis of [0, 1] as const) {
        const isUpsideDown = (last[axis] - first[axis]) * (nowLast[axis] - nowFirst[axis]) <= 0;
        for (let index = 0; index + 1 < points.length; index++) {
            const [before, after] = [(points[index + 1] as Point)[axis] - (points[index] as Point)[axis], (now[index + 1] as Point)[axis] - (now[index] as Point)[axis]];
            if (Math.abs(before) > 0.01 && Math.abs(after) > 0.01 && before * after < 0 && !isUpsideDown) count += 1;
        }
    }
    return count;
}

describe('動いている途中の矩形に合わせた伸び縮み', () => {
    const routes = withBends(routesNow());

    test('ずれが 0 なら、元と同じ', () => {
        const shifts = shiftsFor(routes, RECTS, FRAME);
        for (const route of all(routes)) {
            expect(stretched(route, shifts)).toEqual(route.points);
            expect(stretchedSplit(route, stretched(route, shifts))).toEqual(route.split);
        }
    });

    test.each([
        ['左から右', routes, RECTS, FRAME],
        ['上から下', withBends(flippedRoutes()), new Map([...RECTS].map(([id, rect]) => [id, flipRect(rect)])), flipRect(FRAME)],
    ])('%s、乱数のずれ 1,000 回: 両端が矩形の辺、斜め 0、逆 0、集まる線の最後の点が全部同じ', (_, routes, settledRects, settledFrame) => {
        const random = randomFrom(1229);
        const places = new Set<string>();
        for (let round = 0; round < 1000; round++) {
            const reach = [5, 40, 400][round % 3] as number;
            const shake = (rect: Rect): Rect => ({ x: rect.x + (random() - 0.5) * reach, y: rect.y + (random() - 0.5) * reach, width: rect.width * (0.5 + random()), height: rect.height * (1 + random() * 3) });
            const nodes = new Map([...settledRects].map(([id, rect]) => [id, shake(rect)]));
            const shifts = shiftsFor(routes, nodes, shake(settledFrame), settledRects, settledFrame);
            for (const route of all(routes)) {
                const now = stretched(route, shifts);
                expect(now).toHaveLength(route.points.length);
                expect([route.key, slantedIn(now)]).toEqual([route.key, 0]);
                expect([route.key, round, reversedIn(route, now)]).toEqual([route.key, round, 0]);
                for (const [anchors, settled, point] of [[route.startAnchors, route.points[0], now[0]], [route.endAnchors, route.points.at(-1), now.at(-1)]] as Array<[PointAnchors, Point, Point]>) {
                    for (const axis of [0, 1] as const) {
                        const { on, side } = anchors[axis] as Anchor;
                        if (!('node' in on)) continue;
                        const wanted = edgeOf(nodes.get(on.node) as Rect, settledRects.get(on.node) as Rect, side, axis, settled[axis]);
                        // 見本の線の端は、右と左の辺、下の辺、題の高さに置いてある
                        expect(Math.abs(point[axis] - wanted)).toBeLessThan(0.01);
                    }
                }
                const split = stretchedSplit(route, now);
                if (route.split) expect(changeAt(rounded(now), split as NonNullable<Route['split']>)).toBeLessThanOrEqual(rounded(now).length);
            }
            const hubs = new Set([...['join:2>5', 'join:3>5', 'join:4>5', 'join:2>6'].map((key) => stretched(routes.lines.get(key) as Route, shifts).at(-1)), ...[...routes.joins.values()].map((route) => stretched(route, shifts)[0])].map(String));
            expect(hubs.size).toBe(1);
            places.add([...hubs][0] as string);
        }
        expect(places.size).toBeGreaterThan(900);
    });

    test('兄弟の分かれ目の線は、まっすぐ届いていた子も含めて、動きの間も同じ所に立つ', () => {
        const nodes = new Map([...RECTS].map(([id, rect]) => [id, id === 1 ? rect : { ...rect, x: rect.x + 30, y: rect.y + id * 10 }]));
        const shifts = shiftsFor(routes, nodes, FRAME);
        const turns = ['tree:1>2', 'tree:1>3', 'tree:1>4'].map((key) => stretched(routes.lines.get(key) as Route, shifts)[1]);
        expect(turns).toEqual([[170, 100], [170, 100], [170, 100]]);
        // まっすぐ届いていた子 (30px 下がった) の線は 3 線分になり、色は子の高さの角の手前で変わる
        const route = routes.lines.get('tree:1>3') as Route;
        const now = stretched(route, shifts);
        expect(now).toEqual([[100, 100], [170, 100], [170, 130], [182, 130]]);
        const drawn = rounded(now);
        expect(pointAlong(drawn, changeAt(drawn, stretchedSplit(route, now) as NonNullable<Route['split']>))).toEqual([170, 124]);
    });

    describe('同じノードから出る線の分かれ目', () => {
        const place = (id: number, x: number, y = 100): [number, Rect] => [id, { x, y, width: 60, height: 20 }];
        const turnsOf = (moved: Array<[number, Rect]>, entering: number[] = [], own = routes) => {
            // 残像への線も同じ所で分かれるので、手前に残らないよう遠くへ置く
            const nodes = new Map([...RECTS, place(-7, 400, 240), ...moved]);
            const now = stretchedRoutes(own, shiftsFor(own, nodes, FRAME), new Set(entering));
            for (const route of all(now)) {
                expect([route.key, slantedIn(route.points)]).toEqual([route.key, 0]);
                expect([route.key, reversedIn(all(own).find(({ key }) => key === route.key) as Route, route.points)]).toEqual([route.key, 0]);
            }
            return (keys: string[]) => keys.map((key) => (now.lines.get(key) as Route).points[1]?.[0]);
        };
        const KEYS = ['tree:1>2', 'tree:1>3', 'tree:1>4'];

        test('子が別々の横の位置にいても 1 本。いちばん手前の子に合わせる', () => {
            // 分かれ目は子 2 の左の辺と動くので、そのままなら 238。子 4 は 170 にいる
            expect(turnsOf([place(2, 250, 0), place(3, 250), place(4, 170, 160)])(KEYS)).toEqual([170, 170, 170]);
            // 全部が分かれ目より先にいれば、分かれ目は動くまま
            expect(turnsOf([place(2, 250, 0), place(3, 250), place(4, 250, 160)])(KEYS)).toEqual([238, 238, 238]);
        });

        test('新しく現れる子は、前からいる兄弟の分かれ目を引き寄せない。新しい子どうしではそろえる', () => {
            const moved = [place(2, 180, 0), place(3, 110), place(4, 104, 160)];
            expect(turnsOf(moved, [3, 4])(KEYS)).toEqual([168, 104, 104]);
            expect(turnsOf(moved)(KEYS)).toEqual([104, 104, 104]);
        });

        test('親の出口より後ろにいる子は、ほかの兄弟の分かれ目を引き寄せない', () => {
            expect(turnsOf([place(4, 40, 160)])(KEYS)).toEqual([140, 140, 40]);
        });

        test('同じ所で分かれるツリーでない線も、兄弟とそろえる', () => {
            const chain: Route = { ...(routes.lines.get('tree:1>4') as Route), key: 'chain:1>4', role: 'relation', split: null };
            const more: Routes = { ...routes, lines: new Map([...routes.lines, ['chain:1>4', chain]]), bundles: new Map([...routes.bundles, [0, [...(routes.bundles.get(0) as Route[]), chain]]]) };
            expect(turnsOf([place(2, 250, 0), place(3, 170), place(4, 250, 160)], [], more)([...KEYS, 'chain:1>4'])).toEqual([170, 170, 170, 170]);
        });

        test('ずれがなければ、点も、色の変わる所も元と同じ', () => {
            const now = stretchedRoutes(routes, () => 0, new Set());
            expect(all(now)).toEqual(all(routes));
        });
    });

    describe('作り直さずに済む線', () => {
        const sameShift = (by: Point): ShiftOf => (_, axis) => by[axis === 'x' ? 0 : 1];

        test('どこも動いていなければ、渡した線をそのまま返し、どのまとまりのずれも 0', () => {
            const now = stretchedRoutes(routes, sameShift([0, 0]), new Set());
            for (const [key, route] of routes.lines) expect(now.lines.get(key)).toBe(route);
            expect([...(now.shifts ?? [])]).toEqual([...routes.bundles.keys()].map((bundle) => [bundle, [0, 0]]));
        });

        test('全部が同じだけ動いたまとまりは、平行に動き、色の変わる所はそのまま', () => {
            const now = stretchedRoutes(routes, sameShift([12.5, -30]), new Set());
            for (const [key, { points, split }] of routes.lines) {
                expect(now.lines.get(key)?.points).toEqual(points.map(([x, y]) => [x + 12.5, y - 30]));
                expect(now.lines.get(key)?.split).toBe(split);
            }
            expect([...(now.shifts ?? [])]).toEqual([...routes.bundles.keys()].map((bundle) => [bundle, [12.5, -30]]));
        });

        test('まとまりのどれか 1 つのノードだけが動けば、平行ではないので伸び縮みさせる', () => {
            const nodes = new Map(RECTS).set(4, { x: 152, y: 200, width: 60, height: 20 });
            const now = stretchedRoutes(routes, shiftsFor(routes, nodes, FRAME), new Set());
            const bundle = (routes.lines.get('tree:1>4') as Route).bundle;
            expect(now.shifts?.has(bundle)).toBe(false);
            expect(now.lines.get('tree:1>4')?.points.at(-1)).toEqual([152, 220]);
        });
    });

    test('集約点は、集まる線の出口より手前と、行き先の入口より先へ行かない', () => {
        // 項目 4 の右端が、集約点の動く先 (292) を越えて伸びる
        const wide = new Map(RECTS).set(4, { x: 152, y: 160, width: 160, height: 20 });
        const ends = (shifts: ShiftOf) => stretched(routes.lines.get('join:4>5') as Route, shifts).at(-1);
        expect(ends(shiftsFor(routes, wide, FRAME))).toEqual([312, 100]);
        // 行き先 6 が、集約点より左にいる
        const near = new Map(RECTS).set(6, { x: 270, y: 30, width: 90, height: 20 });
        expect(ends(shiftsFor(routes, near, FRAME))).toEqual([270, 100]);
    });

    test('入る線と出る線の向きが違う集約点では、入る向きの下限と、出る向きの上限を別々に見る', () => {
        // 上から下に入り、左から右へ出る。2 の下から集約点 (180, 60) へ下り、右の 5 へ行く
        const settled = new Map<number, Rect>([
            [2, { x: 150, y: 0, width: 60, height: 20 }],
            [5, { x: 332, y: 50, width: 90, height: 20 }],
        ]);
        const mixed: Routes = withBends(
            drawnRoutesOf(
                {
                    lines: [line(0, [[180, 20], [180, 60], [332, 60]], [node(2, 'middle'), onJoin], [node(2, 'middle'), node(2, 'bottom')], ENTER_TITLE(5), { joinAt: 1 })],
                    joins: [{ point: [180, 60], xAnchor: node(2, 'middle'), yAnchor: node(5, 'title'), linesIn: [0], linesOut: [0], aggregates: [0] }],
                    labelShifts: [],
                },
                { edges: [placed(['join', 2, 5])], aggregates: [{ ...aggregate(5), inner: 'TB', outer: 'LR' }] },
            ),
        );
        const hubAt = (id: number, rect: Rect) => stretched(mixed.lines.get('join:2>5') as Route, shiftsFor(mixed, new Map(settled).set(id, rect), FRAME, settled)).at(-1);
        expect(hubAt(2, { x: 150, y: 0, width: 60, height: 90 })).toEqual([180, 90]);
        expect(hubAt(5, { x: 160, y: 50, width: 90, height: 20 })).toEqual([160, 60]);
    });

    test('途中の線分が逆になる所は、長さが 0 になる', () => {
        // 子 2 が、親の右の端より左から出てくる始め: 分かれ目の線は、親の出口より左へ行かない
        const nodes = new Map(RECTS).set(2, { x: 104, y: 0, width: 100, height: 20 });
        const now = stretched(routes.lines.get('tree:1>2') as Route, shiftsFor(routes, nodes, FRAME));
        expect(now).toEqual([[100, 100], [100, 100], [100, 20], [104, 20]]);
    });

    test('曲がる所を足していない線を渡しても、斜めにならない', () => {
        const nodes = new Map(RECTS).set(6, { x: 500, y: 90, width: 90, height: 20 });
        const now = stretched(routesNow().lines.get('chain:5>6') as Route, shiftsFor(routes, nodes, FRAME));
        expect(slantedIn(now)).toBe(0);
        expect(now.at(-1)).toEqual([500, 100]);
    });

    test('まとまりの角の半径は、動きの間もそろえられる', () => {
        const nodes = new Map(RECTS).set(3, { x: 152, y: 84, width: 100, height: 20 });
        const shifts = shiftsFor(routes, nodes, FRAME);
        const lines = ['tree:1>3', 'tree:1>4'].map((key) => stretched(routes.lines.get(key) as Route, shifts));
        const radii = roundedTogether(lines).map(({ pieces }) => pieces.flatMap((piece) => (piece.kind === 'arc' ? [piece.radius] : [])));
        expect(radii.map(([first]) => first)).toEqual([2, 2]);
    });
});

describe('辺のずれ', () => {
    test('題は上の辺と同じだけ、真ん中は軸ごとの真ん中が動く。どちらかに矩形がなければ 0', () => {
        const settled: Rect = { x: 0, y: 0, width: 100, height: 20 };
        const now: Rect = { x: 10, y: 5, width: 60, height: 40 };
        const shiftOf = shiftsBetween((on) => ('node' in on && on.node === 1 ? settled : undefined), () => now);
        const read = (side: Side, axis: 'x' | 'y') => shiftOf(node(1, side), axis);
        expect([read('left', 'x'), read('right', 'x'), read('top', 'y'), read('bottom', 'y'), read('title', 'y'), read('middle', 'x'), read('middle', 'y')]).toEqual([10, -30, 5, 25, 5, -10, 15]);
        expect(shiftOf(node(2, 'left'), 'x')).toBe(0);
    });

    test('描く細かさの刻みにそろえる。別々の線が同じ物に付いていれば、同じ数だけ動く', () => {
        const shiftOf = shiftsBetween(() => ({ x: 0, y: 0, width: 100, height: 20 }), () => ({ x: 1.23456, y: 7.891, width: 100, height: 20 }));
        expect([shiftOf(node(1, 'left'), 'x'), shiftOf(node(1, 'bottom'), 'y')]).toEqual([1.23, 7.89]);
    });
});
