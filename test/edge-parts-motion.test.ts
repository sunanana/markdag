// 線を描く部品: 枝の開け閉めの途中の線を、乱数で作った図と、乱数で作った道筋で見る。
// 期待は要件から導く: 動きの間は、終わったあとの道筋を、動いているノードに合わせて伸び縮みさせて描く。途中の線も横と縦だけで、
// 端はノードと一緒に動き、集まる線と出る線は集約点でつながり、着いたときは元の道筋と同じになる。
// 落ちたら、種と、何組目かが出る
import { describe, expect, test } from 'vitest';
import type { LayoutInput } from '../src/layout/input-types';
import { boundsOf, layoutDocument, type DocumentLayout, type Rect } from '../src/layout/layout';
import type { Direction, GroupDef } from '../src/model/model';
import { drawRoutes, type DrawnRoute, type DrawnRoutes } from '../src/view/edges/drawn';
import { linePaints, type LineLook, type LinePaint } from '../src/view/edges/owners';
import type { Point } from '../src/view/edges/polyline';
import { drawnRoutesOf, type Anchor, type AnchorOn, type PointAnchors, type Route, type Routes, type Side } from '../src/view/edges/routes';
import { axesOf, shiftsBetween, stretchedRoutes, withBends, withHubShifts } from '../src/view/edges/stretch';
import { passesOf, piecesIn, placesOn, pointOn, shownRanges, within } from './edge-paint';
import { commandsIn, cornersIn, randomFrom, slantedIn } from './edge-parts-common';

type Random = () => number;
type Rects = ReadonlyMap<number, Rect>;
const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
const isNear = (a: readonly number[], b: readonly number[], gap = 0.02): boolean => Math.hypot((a[0] as number) - (b[0] as number), (a[1] as number) - (b[1] as number)) < gap;

const TIMES = [0, 0.07, 0.3, 0.5, 0.8, 0.97];
const between = (from: Rect, to: Rect, t: number): Rect => ({
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    width: from.width + (to.width - from.width) * t,
    height: from.height + (to.height - from.height) * t,
});

// どの線にも、斜めの線分と、数でない値がなく、親の色で描く長さが線に収まっている
function brokenIn({ lines, ghosts, joins, extras }: DrawnRoutes): string[] {
    return [lines, ghosts, joins, extras].flatMap((group) =>
        [...group.values()].flatMap(({ route, drawn, until }) => {
            const numbers = commandsIn(drawn.d).flatMap((command) => command.numbers);
            const found: string[] = [];
            if (![...numbers, ...route.points.flat(), drawn.length, until, ...Object.values(drawn.box)].every(Number.isFinite)) found.push('数でない値');
            if (slantedIn(route.points) + slantedIn(cornersIn(drawn.d)) > 0) found.push('斜めの線分');
            if (until < 0 || until > drawn.length + 1e-6) found.push(`色が変わる所 ${until} が、線の長さ ${drawn.length} の外`);
            return found.map((name) => `${route.key} に${name}: ${JSON.stringify(route.points)}`);
        }),
    );
}

const shapesOf = ({ lines, joins }: DrawnRoutes): Array<[string, string, number]> => [...lines, ...joins].map(([key, { drawn, until }]) => [key, drawn.d, Math.round(until * 100) / 100]);

describe('乱数で作った図の、枝の開け閉め', () => {
    interface Diagram {
        input: LayoutInput;
        model: Parameters<typeof layoutDocument>[1];
        direction: Direction;
        parents: Array<number | null>;
    }

    // 深さ優先の順に番号の付いたノードと、枝を囲む枠 (向きを書いたものもある) と、矢印と合流
    function diagramOf(random: Random): Diagram {
        const count = 6 + Math.floor(random() * 9);
        const parents: Array<number | null> = [null];
        for (let id = 2; id <= count; id++) {
            const path: number[] = [];
            for (let at: number | null = id - 1; at !== null; at = parents[at - 1] ?? null) path.push(at);
            parents.push(pick(random, path));
        }
        const isUnder = (id: number, top: number): boolean => id === top || (parents[id - 1] !== null && isUnder(parents[id - 1] as number, top));
        const ids = parents.map((_, index) => index + 1);
        const groups: GroupDef[] = [];
        const groupsOf = new Map<number, string[]>(ids.map((id) => [id, []]));
        for (const id of ids.slice(1)) {
            if (groups.length >= 2 || random() > 0.2) continue;
            const group: GroupDef = { id: `g${id}`, label: '枠', color: '#888', boundary: true, defined: true, ...(random() < 0.5 ? { direction: pick(random, ['LR', 'TB'] as const) } : {}) };
            groups.push(group);
            for (const member of ids) if (isUnder(member, id)) groupsOf.get(member)?.push(group.id);
        }
        const relations: LayoutInput['relations'] = [];
        const isApart = (a: number, b: number): boolean => !isUnder(a, b) && !isUnder(b, a);
        const add = (kind: LayoutInput['relations'][number]['kind'], source: number, target: number, origin: string): void => {
            if (isApart(source, target)) relations.push({ kind, source, target, origin });
        };
        for (let index = Math.floor(random() * 5); index > 0; index--) add(pick(random, ['chain', 'depends'] as const), pick(random, ids), pick(random, ids), `r${index}`);
        // 1 つの親の子の全部から集める合流。同じ子から 2 つの行き先へ集めることもある
        const tops = ids.filter((id) => parents.filter((parent) => parent === id).length > 1);
        const top = pick(random, tops.length > 0 ? tops : ids);
        for (const target of new Set([pick(random, ids), pick(random, ids)].slice(random() < 0.5 ? 1 : 0))) {
            const sources = ids.filter((id) => parents[id - 1] === top && isApart(id, target));
            if (sources.length > 1) for (const source of sources) add('join', source, target, `j${target}`);
        }
        const direction = pick(random, ['LR', 'TB'] as const);
        return {
            input: {
                name: 'motion',
                nodes: ids.map((id) => ({ id, label: `n${id}`, width: 30 + Math.floor(random() * 140), height: pick(random, [20, 20, 40, 75]), groups: [] })),
                treeEdges: ids.slice(1).map((id) => ({ source: parents[id - 1] as number, target: id })),
                relations,
                suppressRootLine: [],
                folded: [],
            },
            model: { groups, groupsOf },
            direction,
            parents,
        };
    }

    // 動きの途中の、枠の矩形。メンバーを囲む矩形に、止まったときと同じ余白を付ける
    function outlineAt({ frames, rects }: DocumentLayout, { groups }: Diagram['model'], now: Rects, { group, member }: { group: number; member: number }): Rect | undefined {
        const frame = frames.find((item) => item.group.id === groups[group]?.id && item.members.includes(member));
        if (!frame?.outline) return undefined;
        const [settled, current] = [rects, now].map((places) => boundsOf(frame.members.flatMap((id) => places.get(id) ?? []))) as [Rect, Rect];
        const { x, y, width, height } = frame.outline;
        return { x: current.x + x - settled.x, y: current.y + y - settled.y, width: current.width + width - settled.width, height: current.height + height - settled.height };
    }

    const foldOf = (random: Random, { parents }: Diagram): number[] => parents.flatMap((_, index) => (parents.includes(index + 1) && index > 0 && random() < 0.35 ? [index + 1] : []));

    interface Motion {
        name: string;
        layout: DocumentLayout;
        routes: Routes;
        entering: Set<number>;
        rectsAt: (t: number) => Rects;
        routesAt: (now: Rects) => Routes;
    }

    const ROUNDS = 100;
    const made = new Map<number, Motion[]>();
    // 開閉の前の図と後の図の組。前の図は、別の開け閉めの途中のこともある
    function motionsOf(seed: number): Motion[] {
        const known = made.get(seed);
        if (known) return known;
        const random = randomFrom(seed);
        const motions = Array.from({ length: ROUNDS }, (_, round): Motion => {
            const diagram = diagramOf(random);
            const layoutWith = (folded: number[]): DocumentLayout => layoutDocument({ ...diagram.input, folded }, diagram.model, { direction: diagram.direction });
            const [first, second, layout] = [foldOf(random, diagram), foldOf(random, diagram), foldOf(random, diagram)].map(layoutWith) as [DocumentLayout, DocumentLayout, DocumentLayout];
            const midway = random() < 0.5 ? 0 : random();
            const before = new Map([...first.rects].flatMap(([id, rect]) => {
                const goal = second.rects.get(id);
                return midway > 0 && !goal ? [] : [[id, goal ? between(rect, goal, midway) : rect] as const];
            }));
            // 新しく現れるノードは、見えている先祖の右端から出てくる
            const originOf = (id: number): Rect => {
                for (let at = diagram.parents[id - 1] ?? null; at !== null; at = diagram.parents[at - 1] ?? null) {
                    const parent = before.get(at);
                    if (parent) return { ...(layout.rects.get(id) as Rect), x: parent.x + parent.width, y: parent.y };
                }
                return layout.rects.get(id) as Rect;
            };
            const starts = new Map([...layout.rects.keys()].map((id) => [id, before.get(id) ?? originOf(id)]));
            const routes = withBends(drawnRoutesOf(layout.routing, layout));
            const entering = new Set([...layout.rects.keys()].filter((id) => !before.has(id)));
            const rectOf = (on: AnchorOn, now: Rects): Rect | undefined => ('node' in on ? now.get(on.node) : 'frame' in on ? outlineAt(layout, diagram.model, now, on.frame) : undefined);
            return {
                name: `種 ${seed} の ${round} 組目 (${diagram.direction}、線 ${routes.lines.size} 本)`,
                layout,
                routes,
                entering,
                rectsAt: (t) => new Map([...layout.rects].map(([id, rect]) => [id, between(starts.get(id) as Rect, rect, t)])),
                routesAt: (now) => stretchedRoutes(routes, withHubShifts(routes, shiftsBetween((on) => rectOf(on, layout.rects), (on) => rectOf(on, now))), entering),
            };
        });
        made.set(seed, motions);
        return motions;
    }

    const targetOf = (key: string): number => Number(/>(\d+)$/.exec(key)?.[1]);
    const SEEDS = [201, 202, 203, 204, 205, 206];

    test.each(SEEDS)('途中のどのこまにも、斜めの線分と、数でない値がない (種 %i)', (seed) => {
        const wrong: string[] = [];
        for (const { name, rectsAt, routesAt } of motionsOf(seed)) for (const t of TIMES) wrong.push(...brokenIn(drawRoutes(routesAt(rectsAt(t)))).map((found) => `${name} の t = ${t}: ${found}`));
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('着いたこまは、元の道筋をそのまま描いた線と同じ (種 %i)', (seed) => {
        for (const { name, layout, rectsAt, routesAt } of motionsOf(seed)) {
            const plain = shapesOf(drawRoutes(drawnRoutesOf(layout.routing, layout)));
            expect(shapesOf(drawRoutes(routesAt(rectsAt(1)))), name).toEqual(plain);
        }
    });

    test.each(SEEDS)('線の端は、どのこまでも、付いているノードと同じだけ動く。集まる線の終わりと出る線の始まりは同じ点 (種 %i)', (seed) => {
        const wrong: string[] = [];
        let hubs = 0;
        for (const { name, layout, routes, rectsAt, routesAt } of motionsOf(seed)) {
            for (const t of TIMES) {
                const rects = rectsAt(t);
                const now = routesAt(rects);
                const follows = (point: Point, settled: Point, id: number): boolean => {
                    const [from, to] = [layout.rects.get(id) as Rect, rects.get(id) as Rect];
                    return isNear(point, [settled[0] + to.x - from.x, settled[1] + to.y - from.y]);
                };
                for (const [key, { role, points }] of now.lines) {
                    const settled = (routes.lines.get(key) as Route).points;
                    const [source, target] = (/(\d+)>(\d+)$/.exec(key) ?? []).slice(1).map(Number) as [number, number];
                    if (!follows(points[0] as Point, settled[0] as Point, source)) wrong.push(`${name} の t = ${t}: ${key} の始点がノード ${source} から離れる`);
                    if (role !== 'into' && !follows(points.at(-1) as Point, settled.at(-1) as Point, target)) wrong.push(`${name} の t = ${t}: ${key} の終わりがノード ${target} から離れる`);
                }
                for (const { into, out } of routes.hubs) {
                    const ends = [...into.map((key) => now.lines.get(key)?.points.at(-1)), ...out.map((key) => now.joins.get(key)?.points[0])].flatMap((point) => (point ? [point] : []));
                    if (out.length === 0) continue;
                    hubs += 1;
                    if (ends.length < 2 || !ends.every((point) => isNear(point, ends[0] as Point))) wrong.push(`${name} の t = ${t}: 集約点が ${JSON.stringify(ends)} に分かれる`);
                }
                for (const [key, { points }] of now.joins) {
                    if (!follows(points.at(-1) as Point, routes.joins.get(key)?.points.at(-1) as Point, targetOf(key))) wrong.push(`${name} の t = ${t}: ${key} の終わりがノードから離れる`);
                }
            }
        }
        expect(hubs).toBeGreaterThan(TIMES.length * 20);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    // 初めから終わりまで 1 つの向きにだけ進む道筋か
    const isOneWay = (points: readonly Point[], at: 0 | 1): boolean => {
        const steps = points.slice(1).map((point, index) => point[at] - (points[index] as Point)[at]);
        return steps.every((step) => step > -0.01) || steps.every((step) => step < 0.01);
    };

    test.each(SEEDS)('終わったあとと同じ向きに両端が並ぶ線は、途中で後ろへ戻らない (種 %i)', (seed) => {
        const wrong: string[] = [];
        let count = 0;
        for (const { name, routes, rectsAt, routesAt } of motionsOf(seed)) {
            for (const t of TIMES) {
                const now = routesAt(rectsAt(t));
                for (const group of ['lines', 'joins'] as const) {
                    for (const [key, { points }] of now[group]) {
                        const settled = (routes[group].get(key) as Route).points;
                        for (const at of [0, 1] as const) {
                            const [wanted, have] = [settled, points].map((list) => (list.at(-1) as Point)[at] - (list[0] as Point)[at]) as [number, number];
                            if (!isOneWay(settled, at) || wanted * have < 0 || Math.abs(wanted) < 0.02) continue;
                            count += 1;
                            if (!isOneWay(points, at)) wrong.push(`${name} の t = ${t}: ${key} が ${'xy'[at]} の向きに戻る: ${JSON.stringify(settled)} → ${JSON.stringify(points)}`);
                        }
                    }
                }
            }
        }
        expect(count).toBeGreaterThan(1000);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test(`曲がって入る子の線は、途中でも、子へ曲がる最後の角の手前まで親の色 (種 ${SEEDS.join('、')})`, () => {
        const wrong: string[] = [];
        let count = 0;
        for (const { name, routes, rectsAt, routesAt } of SEEDS.flatMap(motionsOf)) {
            for (const t of [...TIMES, 1]) {
                for (const { route, drawn, until } of drawRoutes(routesAt(rectsAt(t))).lines.values()) {
                    const split = routes.lines.get(route.key)?.split;
                    const arcs = drawn.pieces.filter(({ kind }) => kind === 'arc');
                    // 分かれ目のある (始点から子の色でない) 線の、曲がる角が 2 つのこま
                    if (!split || split.segment !== 1 || arcs.length !== 2) continue;
                    count += 1;
                    if (Math.abs(until - (arcs[1]?.start as number)) > 0.02) wrong.push(`${name} の t = ${t}: ${route.key} は ${until.toFixed(2)} で色が変わる。角は ${arcs.map(({ start }) => start.toFixed(2)).join('、')}: ${JSON.stringify(route.points)}`);
                }
            }
        }
        expect(count).toBeGreaterThan(3000);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('選んだ線は、途中のどのこまでも、始点から行き先まで自分で描く。着いたこまでは、どの場所も描くのは 1 本だけ (種 %i)', (seed) => {
        const random = randomFrom(seed);
        const wrong: string[] = [];
        let shared = 0;
        for (const { name, rectsAt, routesAt } of motionsOf(seed)) {
            for (const t of [pick(random, TIMES), 1]) {
                const { lines, joins } = drawRoutes(routesAt(rectsAt(t)));
                const all = [...lines.values(), ...joins.values()];
                const chosen = pick(random, all);
                const looks = all.map((line): LineLook => {
                    const [isTree, isSelected] = [line.route.role === 'tree', line === chosen];
                    return { line, opacity: isSelected ? 1 : isTree ? 0.3 : 0.1, width: isSelected ? 3 : isTree ? 1.75 : 1.6, isSelected, isMarked: false, isWhole: false, isAside: false, hasCasing: !isTree, arrow: isTree ? null : 'arrow' };
                });
                const parts = [...looks.map((look) => ({ look, part: 'line' as const })), ...looks.flatMap((look) => (look.arrow === null ? [{ look, part: 'trunk' as const }] : []))];
                const paints = linePaints(parts, true);
                const shapes = all.map((line) => ({ line, pieces: piecesIn(line.drawn.d), paint: paints.get(line.route.key) as LinePaint }));
                const isPainted = ({ dashes, trunk }: LinePaint, at: number): boolean | null => {
                    const [byTrunk, byLine] = [within(at, trunk, 0.1), dashes === null ? true : within(at, shownRanges(dashes), 0.1)];
                    return byTrunk === null || byLine === null ? null : byTrunk || byLine;
                };
                for (const { line, pieces, paint } of shapes) {
                    if (t !== 1 && line !== chosen) continue;
                    for (const place of placesOn(pieces, 12)) {
                        if (place.piece.length < 0.5) continue;
                        const said = `${name} の t = ${t}: ${chosen.route.key} を選ぶと、${line.route.key} の (${pointOn(place).map((value) => value.toFixed(2)).join()})`;
                        if (line === chosen && isPainted(paint, place.at) === false) wrong.push(`${said} を自分で描かない`);
                        if (t !== 1) continue;
                        const passing = shapes.flatMap((other) => passesOf(other.pieces, place.piece, place.into).map((at) => ({ key: other.line.route.key, painted: isPainted(other.paint, at) })));
                        if (passing.some(({ painted }) => painted === null)) continue;
                        if (passing.length > 1) shared += 1;
                        const painting = new Set(passing.filter(({ painted }) => painted).map(({ key }) => key));
                        if (painting.size !== 1) wrong.push(`${said} を描くのは ${[...painting].join('、') || 'なし'}`);
                    }
                }
            }
        }
        expect(shared).toBeGreaterThan(500);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('同じ親の子への線は、途中でも 1 か所で分かれる。今出てきた子と、親の後ろにいる子は見ない (種 %i)', (seed) => {
        const wrong: string[] = [];
        let count = 0;
        for (const { name, routes, entering, rectsAt, routesAt } of motionsOf(seed)) {
            for (const t of TIMES) {
                const now = routesAt(rectsAt(t));
                for (const members of routes.bundles.values()) {
                    // 曲がって入る線。始点から出た向きの座標で、分かれ目を比べる
                    const trees = members.filter(({ key, role, points }) => role === 'tree' && points.length >= 4 && !entering.has(targetOf(key)));
                    const at = trees[0] && axesOf(trees[0].points)[0] === 'x' ? 1 : 0;
                    const turnOf = ({ points }: Route): number => (points[1] as Point)[at];
                    const mates = trees.filter((route) => Math.abs(turnOf(route) - turnOf(trees[0] as Route)) < 0.01).map(({ key }) => now.lines.get(key) as Route);
                    const ahead = mates.filter((route) => turnOf(route) >= (route.points[0] as Point)[at]);
                    if (ahead.length < 2) continue;
                    count += 1;
                    if (ahead.some((route) => Math.abs(turnOf(route) - turnOf(ahead[0] as Route)) > 0.02)) wrong.push(`${name} の t = ${t}: ${ahead.map(({ key, points }) => `${key} ${JSON.stringify(points)}`).join('、')}`);
                }
            }
        }
        expect(count).toBeGreaterThan(100);
        expect(wrong.slice(0, 5)).toEqual([]);
    });
});

describe('乱数で作った道筋と、乱数の動き', () => {
    interface Stretch {
        name: string;
        // 点を足す前の道筋
        plain: Routes;
        routes: Routes;
        settled: Rects;
        now: Rects;
    }
    const NODES = [1, 2, 3, 4, 5];
    const rectOf = (random: Random): Rect => ({ x: Math.round(random() * 800) / 2, y: Math.round(random() * 800) / 2, width: Math.round(random() * 200), height: pick(random, [20, 34, 80]) });
    const sideAt = ({ x, y, width, height }: Rect, side: Side, axis: 'x' | 'y'): number =>
        side === 'left' ? x : side === 'right' ? x + width : side === 'bottom' ? y + height : side === 'middle' ? (axis === 'x' ? x + width / 2 : y + height / 2) : y;

    // ノード a から b への道筋。途中の線分は、どのノードの辺とも一緒に動きうるし、何とも動かないこともある
    function routeOf(random: Random, key: string, rects: Rects, isDown: boolean): Route {
        const [a, b] = [pick(random, NODES), pick(random, NODES)];
        const on = (node: number, side: Side): Anchor => ({ on: { node }, side });
        const startAnchors: PointAnchors = isDown ? [on(a, 'middle'), on(a, 'bottom')] : [on(a, 'right'), on(a, pick(random, ['bottom', 'title'] as const))];
        const endAnchors: PointAnchors = isDown ? [on(b, 'middle'), on(b, 'top')] : [on(b, 'left'), on(b, pick(random, ['bottom', 'title'] as const))];
        const pointOf = ([x, y]: PointAnchors): Point => [sideAt(rects.get((x as Anchor & { on: { node: number } }).on.node) as Rect, (x as Anchor).side, 'x'), sideAt(rects.get((y as Anchor & { on: { node: number } }).on.node) as Rect, (y as Anchor).side, 'y')];
        const [start, end] = [pointOf(startAnchors), pointOf(endAnchors)];
        const points: Point[] = [start];
        const anchors: Array<Anchor | null> = [];
        // 出る向きと入る向きが同じなので、線分の数は奇数
        const [along, across] = isDown ? ([1, 0] as const) : ([0, 1] as const);
        const turns = start[across] === end[across] ? 0 : 1 + Math.floor(random() * 3) * (random() < 0.4 ? 1 : 0);
        for (let index = 0; index < turns; index++) {
            const [last, turn, next] = [points.at(-1) as Point, Math.round(random() * 800) / 2, index === turns - 1 ? end[across] : Math.round(random() * 800) / 2];
            const [to, then] = [[...last], [...last]] as [Point, Point];
            to[along] = then[along] = turn;
            then[across] = next;
            points.push(to, then);
            anchors.push(index === 0 ? (startAnchors[across] ?? null) : null, random() < 0.7 ? on(pick(random, NODES), isDown ? pick(random, ['top', 'bottom'] as const) : pick(random, ['left', 'right'] as const)) : null);
        }
        points.push(end);
        anchors.push(endAnchors[across] ?? null);
        const segment = Math.min(1, points.length - 2);
        const length = Math.hypot((points[segment + 1] as Point)[0] - (points[segment] as Point)[0], (points[segment + 1] as Point)[1] - (points[segment] as Point)[1]);
        const isTree = random() < 0.4;
        return { key, role: isTree ? 'tree' : 'relation', points, anchors, startAnchors, endAnchors, split: isTree ? { segment, length: random() < 0.5 ? Math.max(0, length - 6) : length * random() } : null, bundle: 0 };
    }

    // move は、終わったあとの矩形から、今のこまの矩形を作る
    function stretchesOf(seed: number, rounds: number, move: (random: Random) => (rect: Rect) => Rect): Stretch[] {
        const random = randomFrom(seed);
        return Array.from({ length: rounds }, (_, round): Stretch => {
            const isDown = random() < 0.5;
            const settled = new Map(NODES.map((id) => [id, rectOf(random)]));
            const list = Array.from({ length: 1 + Math.floor(random() * 5) }, (__, index) => routeOf(random, `line${index}`, settled, isDown));
            const plain: Routes = { lines: new Map(list.map((route) => [route.key, route])), ghosts: new Map(), joins: new Map(), extras: new Map(), hubs: [], bundles: new Map([[0, list]]), labelShifts: [] };
            const moved = move(random);
            return { name: `種 ${seed} の ${round} 組目`, plain, routes: withBends(plain), settled, now: new Map([...settled].map(([id, rect]) => [id, moved(rect)])) };
        });
    }
    const nowOf = ({ routes, settled, now }: Stretch): Routes => {
        const placeIn = (rects: Rects) => ({ ...on }: AnchorOn): Rect | undefined => ('node' in on ? rects.get(on.node) : undefined);
        return stretchedRoutes(routes, shiftsBetween(placeIn(settled), placeIn(now)), new Set());
    };

    const SEEDS = [301, 302, 303, 304];
    const ROUNDS = 500;
    const SIZES = [0.004, 0.3, 40, 900];

    test.each(SEEDS)('どう動かしても、斜めの線分と数でない値がなく、端はノードの辺から離れない (種 %i)', (seed) => {
        const wrong: string[] = [];
        const stretches = stretchesOf(seed, ROUNDS, (random) => {
            const size = pick(random, SIZES);
            const by = (): number => (random() < 0.25 ? 0 : (random() * 2 - 1) * size);
            return ({ x, y, width, height }) => ({ x: x + by(), y: y + by(), width: Math.max(0, width + by()), height: Math.max(0, height + by()) });
        });
        for (const stretch of stretches) {
            const now = nowOf(stretch);
            wrong.push(...brokenIn(drawRoutes(now)).map((found) => `${stretch.name}: ${found}`));
            for (const [key, { points, startAnchors, endAnchors }] of now.lines) {
                for (const [point, anchors] of [[points[0], startAnchors], [points.at(-1), endAnchors]] as Array<[Point, PointAnchors]>) {
                    const wanted = anchors.map((anchor, at) => {
                        const { on, side } = anchor as Anchor & { on: { node: number } };
                        return sideAt(stretch.now.get(on.node) as Rect, side, at === 0 ? 'x' : 'y');
                    });
                    if (!isNear(point, wanted)) wrong.push(`${stretch.name}: ${key} の端が ${JSON.stringify(point)}、辺は ${JSON.stringify(wanted)}`);
                }
            }
        }
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('何も動いていないこまは元の道筋と同じで、全部が同じだけ動いたこまは、そのまま平行にずれる (種 %i)', (seed) => {
        for (const stretch of stretchesOf(seed, ROUNDS, () => (rect) => rect)) expect(shapesOf(drawRoutes(nowOf(stretch))), stretch.name).toEqual(shapesOf(drawRoutes(stretch.plain)));
        const [dx, dy] = [37, -120];
        for (const stretch of stretchesOf(seed, ROUNDS, () => (rect) => ({ ...rect, x: rect.x + dx, y: rect.y + dy }))) {
            const [now, plain] = [drawRoutes(nowOf(stretch)), drawRoutes(stretch.plain)];
            for (const [key, { drawn, until }] of now.lines) {
                const settled = plain.lines.get(key) as DrawnRoute;
                const numbersOf = (d: string): number[] => commandsIn(d).flatMap(({ numbers }) => numbers);
                const want = numbersOf(settled.drawn.d).map((value, index) => value + (index % 2 === 0 ? dx : dy));
                expect(numbersOf(drawn.d).length, `${stretch.name}: ${key}`).toBe(want.length);
                numbersOf(drawn.d).forEach((value, index) => expect(Math.abs(value - (want[index] as number)), `${stretch.name}: ${key}`).toBeLessThan(0.02));
                expect(until, `${stretch.name}: ${key}`).toBeCloseTo(settled.until, 1);
            }
        }
    });
});
