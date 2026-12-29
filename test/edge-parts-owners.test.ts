// 線を描く部品: 乱数で作った線のまとまり (同じ始点から分かれる線、同じ終わりへ合わさる線、途中だけ重なる線) で、重なった所の描き分けを見る。
// 期待は要件から導く: 薄くした線が何本重なっても 1 本分の濃さで、描かれない所はない。選んだ線は、ほかの線と共有している所も含めて
// 始点から行き先まで途切れない。矢じりは同じ所に 1 つだけ見せる。
// 描く所は、ブラウザと同じ決まりで stroke-dasharray を読んで確かめる。落ちたら、種と、何組目かが出る
import { describe, expect, test } from 'vitest';
import { drawRoutes, type DrawnRoute } from '../src/view/edges/drawn';
import { drawingOrder } from '../src/view/edges/order';
import { linePaints, repaints, type LineLook, type LinePaint, type PaintedPart } from '../src/view/edges/owners';
import { shifted, type Point } from '../src/view/edges/polyline';
import type { Route, Routes } from '../src/view/edges/routes';
import { passesOf, piecesIn, placesOn, shownRanges, within, type StrokePiece, type StrokePlace } from './edge-paint';
import { isIn, randomFrom } from './edge-parts-common';

const ROUNDS = 60;
const SEEDS = [101, 102, 103, 104];
// 選んでいるときの濃さ: 選んだ線、ツリーの線、関係のない線
const [PICKED, FAINT_TREE, FAINT] = [1, 0.3, 0.1];

interface Scene {
    lines: DrawnRoute[];
    // 描く順
    order: Array<{ key: string; part: PaintedPart['part'] }>;
}

type Random = () => number;
const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;

// 始点 (0, 60) から x = 40 で分かれる子、同じ始点から出る矢印、(300, end) へ x = 240 で合わさる矢印、x = 40 の線の途中に乗る矢印。
// 矢印の終わりにはノードがあるので、ほかの線がその先へ通り抜けないように、x = 180 で終わる線の高さだけを 5 ずらす
function sceneOf(random: Random, isDown: boolean): Scene {
    const START = 60;
    const height = (): number => Math.round(random() * 24) * 10;
    const end = height();
    const routes: Route[] = [];
    const place = ([x, y]: Point): Point => (isDown ? [y, x] : [x, y]);
    const add = (key: string, role: Route['role'], points: Point[], split: Route['split'] = null): void =>
        void routes.push({ key, role, points: points.map(place), anchors: [], startAnchors: [null, null], endAnchors: [null, null], split, bundle: 0 });

    const heights = Array.from({ length: 25 }, (_, index) => index * 10).filter((y) => y !== START);
    const children = [...new Set(Array.from({ length: Math.floor(random() * 5) }, height))];
    children.forEach((y, index) => {
        const isStraight = y === START;
        // 子が 1 つの線は、始点から子の色
        const isOnly = children.length === 1;
        const points: Point[] = isStraight ? [[0, START], [52, START]] : [[0, START], [40, START], [40, y], [52, y]];
        add(`tree${index}`, 'tree', points, isOnly ? { segment: 0, length: 0 } : isStraight ? { segment: 0, length: 40 } : { segment: 1, length: Math.abs(y - START) - 6 });
    });
    const count = (children.length === 0 ? 2 : 0) + Math.floor(random() * 7);
    for (let index = 0; index < count; index++) {
        const [turn, y, goal] = [random() < 0.7 ? 40 : 60 + Math.round(random() * 5) * 10, pick(random, heights), random() < 0.15 ? START : height() + 5];
        const kind = random();
        // 分かれるだけの線
        if (kind < 0.35) add(`fan${index}`, 'relation', goal === START ? [[0, START], [180, START]] : [[0, START], [turn, START], [turn, goal], [180, goal]]);
        // 分かれてから、ほかの線と合わさる線
        else if (kind < 0.6) add(`both${index}`, 'relation', [[0, START], [turn, START], [turn, y], [240, y], [240, end], [300, end]]);
        // 別の始点から来て合わさる線。集約点までの線と、集約点から先の線のこともある
        else if (kind < 0.85) add(`gather${index}`, 'relation', [[150, y], [240, y], [240, end], [300, end]]);
        // 分かれ目の縦の線に、途中から乗って途中で離れる線。向きは上下のどちらも
        else add(`cross${index}`, 'relation', [[-30, y], [40, y], [40, goal], [180, goal]]);
    }

    const all: Routes = { lines: new Map(routes.map((route) => [route.key, route])), ghosts: new Map(), joins: new Map(), extras: new Map(), hubs: [], bundles: new Map([[0, routes]]), labelShifts: [] };
    const lines = [...drawRoutes(all).lines.values()];
    const items = drawingOrder(routes.map(({ key, role }) => ({ key, source: 1, isTree: role === 'tree', width: role === 'tree' ? pick(random, [1.375, 1.6, 1.75, 2.5]) : 1.6, bundle: 0 })));
    const trees = routes.filter(({ role }) => role === 'tree');
    return { lines, order: items.flatMap((item): Scene['order'] => ('line' in item ? [{ key: item.line, part: 'line' }] : trees.map(({ key }) => ({ key, part: 'trunk' })))) };
}

type Dress = (random: Random, lines: readonly DrawnRoute[]) => (line: DrawnRoute) => Partial<LineLook>;
const isTree = ({ route }: DrawnRoute): boolean => route.role === 'tree';
const faintOf = (line: DrawnRoute): number => (isTree(line) ? FAINT_TREE : FAINT);

const paintsOf = ({ lines, order }: Scene, dress: (line: DrawnRoute) => Partial<LineLook>, isShaded = true): { looks: Map<string, LineLook>; paints: Map<string, LinePaint> } => {
    const looks = new Map(lines.map((line): [string, LineLook] => [
        line.route.key,
        { line, opacity: 1, width: 1.6, isSelected: false, isMarked: false, isWhole: false, isAside: false, hasCasing: !isTree(line), arrow: isTree(line) ? null : 'url(#arrow)', ...dress(line) },
    ]));
    return { looks, paints: linePaints(order.map(({ key, part }) => ({ look: looks.get(key) as LineLook, part })), isShaded) };
};

const visibleAt = (dashes: string | null, length: number): boolean | null => (dashes === null ? true : within(length, shownRanges(dashes)));

// 描いた線の形。d から読み戻す
const piecesOf = new WeakMap<DrawnRoute, StrokePiece[]>();
function shapeOf(line: DrawnRoute): StrokePiece[] {
    const pieces = piecesOf.get(line) ?? piecesIn(line.drawn.d);
    piecesOf.set(line, pieces);
    return pieces;
}
// 線の上を見る間隔 (px)
const STEP = 4;
const placesOf = (line: DrawnRoute): StrokePlace[] => placesOn(shapeOf(line), STEP);
const passesAt = (line: DrawnRoute, { piece, into }: StrokePlace): number[] => passesOf(shapeOf(line), piece, into);

// length の所を、線か幹が描いているか
function paintsAt({ dashes, trunk }: LinePaint, length: number): boolean | null {
    const [byTrunk, byLine] = [within(length, trunk), visibleAt(dashes, length)];
    return byTrunk === null || byLine === null ? null : byTrunk || byLine;
}

// 全部の線の上で、そこを通る線と、そのうち描いている線を求める
function eachPlace({ lines }: Scene, looks: Map<string, LineLook>, paints: Map<string, LinePaint>, look: (name: string, passing: LineLook[], painting: LineLook[]) => void): void {
    const shown = lines.filter(({ route }) => !looks.get(route.key)?.isAside);
    for (const line of shown) {
        for (const place of placesOf(line)) {
            const passing = shown.flatMap((other) => passesAt(other, place).map((at) => ({ own: looks.get(other.route.key) as LineLook, paints: paintsAt(paints.get(other.route.key) as LinePaint, at) })));
            if (passing.some((other) => other.paints === null)) continue;
            look(`${line.route.key} の ${place.at.toFixed(2)}`, passing.map(({ own }) => own), passing.flatMap(({ own, paints: isPainting }) => (isPainting ? [own] : [])));
        }
    }
}

// 全部をその見た目で描く線、印のある線、選んだ線、濃い線、太い線の順に目立つ
const WEIGHTS: Array<(look: LineLook) => number> = [({ isWhole }) => Number(isWhole), ({ isMarked }) => Number(isMarked), ({ isSelected }) => Number(isSelected), ({ opacity }) => opacity, ({ width }) => width];
const mostVisible = (list: LineLook[]): LineLook[] =>
    WEIGHTS.reduce((best, weigh) => {
        const most = Math.max(...best.map(weigh));
        return best.filter((look) => weigh(look) === most);
    }, list);
const nameOf = (list: readonly LineLook[]): string => list.map(({ line }) => line.route.key).join('、') || 'なし';

const DRESSES: Array<[name: string, dress: Dress]> = [
    ['どの線も濃さが違う', (_, lines) => {
        const order = new Map(lines.map(({ route }, index) => [route.key, index]));
        return ({ route }) => ({ opacity: 0.95 - (((order.get(route.key) ?? 0) * 7) % 11) * 0.08 });
    }],
    ['濃さも太さもまちまち', (random) => () => ({ opacity: pick(random, [0.1, 0.3, 0.6, 1]), width: pick(random, [1.375, 1.6, 3]) })],
    ['1 本を選んで、ほかは薄い', (random, lines) => {
        const chosen = pick(random, lines);
        return (line) => (line === chosen ? { opacity: PICKED, width: 3, isSelected: true } : { opacity: faintOf(line) });
    }],
    ['差分の印のある線と、上に別の線を描いてある線', (random) => (line) => {
        const [isMarked, isAside] = [random() < 0.4, random() < 0.5];
        return isMarked ? { isMarked, isAside } : { opacity: isTree(line) ? 0.35 : 0.25 };
    }],
    ['1 本だけ、全部をその見た目で描く', (random, lines) => {
        const chosen = pick(random, lines);
        return (line) => (line === chosen ? { isWhole: true, opacity: 0.6 } : { opacity: pick(random, [0.3, 1]), isSelected: random() < 0.2 });
    }],
];

const eachScene = (seed: number, isDown: boolean, look: (scene: Scene, random: Random, round: string) => void): void => {
    const random = randomFrom(seed);
    for (let round = 0; round < ROUNDS; round++) look(sceneOf(random, isDown), random, `種 ${seed} の ${round} 組目`);
};

describe.each([['左から右', false], ['上から下', true]] as const)('乱数の線のまとまりの描き分け: %s', (_, isDown) => {
    describe.each(DRESSES)('%s', (__, dress) => {
        test.each(SEEDS)('どの場所も、描くのは 1 本だけで、いちばん目立つ線。描かれない所はない (種 %i)', (seed) => {
            const wrong: string[] = [];
            let count = 0;
            eachScene(seed, isDown, (scene, random, round) => {
                const { looks, paints } = paintsOf(scene, dress(random, scene.lines));
                eachPlace(scene, looks, paints, (name, passing, painting) => {
                    if (passing.length > 1) count += 1;
                    const best = mostVisible(passing);
                    if (painting.length !== 1 || !best.includes(painting[0] as LineLook)) wrong.push(`${round}: ${name} を通るのは ${nameOf(passing)}、描くのは ${nameOf(painting)}、いちばん目立つのは ${nameOf(best)}`);
                });
            });
            expect(count).toBeGreaterThan(ROUNDS * 10);
            expect(wrong.slice(0, 5)).toEqual([]);
        });
    });

    test.each(SEEDS)('選んだ線は、どれを選んでも、始点から行き先まで途切れない (種 %i)', (seed) => {
        const wrong: string[] = [];
        eachScene(seed, isDown, (scene, _random, round) => {
            for (const chosen of scene.lines) {
                const { paints } = paintsOf(scene, (line) => (line === chosen ? { opacity: PICKED, width: 3, isSelected: true } : { opacity: faintOf(line) }));
                const paint = paints.get(chosen.route.key) as LinePaint;
                const missing = placesOf(chosen).filter(({ at }) => paintsAt(paint, at) === false);
                if (missing.length > 0 || !paint.showsArrow) wrong.push(`${round}: ${chosen.route.key} の ${missing.map(({ at }) => at.toFixed(2)).join('、')}、矢じり ${paint.showsArrow}`);
            }
        });
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('全部をその見た目で描く線は、属性の破線がなく、親の色の側も自分で描く (種 %i)', (seed) => {
        const wrong: string[] = [];
        eachScene(seed, isDown, (scene, random, round) => {
            for (const chosen of scene.lines) {
                const { paints } = paintsOf(scene, (line) => ({ opacity: pick(random, [0.3, 1]), isWhole: line === chosen, isSelected: random() < 0.3, isMarked: random() < 0.3 }));
                const { dashes, trunk, showsArrow } = paints.get(chosen.route.key) as LinePaint;
                if (dashes !== null || trunk.length > 0 || !showsArrow) wrong.push(`${round}: ${chosen.route.key} の ${dashes}、幹 ${trunk.length}、矢じり ${showsArrow}`);
            }
        });
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('同じ終わりへ着く矢じりは 1 つだけ見え、それは線の終わりを描いている線のもの (種 %i)', (seed) => {
        const wrong: string[] = [];
        let shared = 0;
        eachScene(seed, isDown, (scene, random, round) => {
            const { looks, paints } = paintsOf(scene, () => ({ opacity: pick(random, [0.1, 0.3, 1]), isSelected: random() < 0.2, isMarked: random() < 0.1 }));
            const ends = new Map<string, string[]>();
            for (const { route: { key, role, points } } of scene.lines) {
                const end = String(points.at(-1));
                if (role !== 'tree') ends.set(end, [...(ends.get(end) ?? []), key]);
            }
            for (const [end, keys] of ends) {
                if (keys.length > 1) shared += 1;
                const shown = keys.filter((key) => paints.get(key)?.showsArrow);
                const drawing = keys.filter((key) => paintsAt(paints.get(key) as LinePaint, (looks.get(key) as LineLook).line.drawn.length - 0.5));
                if (shown.length !== 1 || drawing.join() !== shown.join()) wrong.push(`${round}: ${end} に見えるのは ${shown.join('、') || 'なし'}、終わりを描くのは ${drawing.join('、') || 'なし'}`);
            }
        });
        expect(shared).toBeGreaterThan(5);
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('濃さの違う線のない図では、どの線も自分の所の全部を描く (種 %i)', (seed) => {
        const wrong: string[] = [];
        eachScene(seed, isDown, (scene, _random, round) => {
            const { paints } = paintsOf(scene, () => ({}), false);
            for (const line of scene.lines) {
                const paint = paints.get(line.route.key) as LinePaint;
                // 親の色の側は幹が、その先は線が描く
                for (const { at } of placesOf(line)) {
                    const [byTrunk, byLine] = [isIn(at, paint.trunk), visibleAt(paint.dashes, at)];
                    if (byLine !== null && (byTrunk !== (at < line.until) || byLine !== (at >= line.until))) wrong.push(`${round}: ${line.route.key} の ${at.toFixed(2)} は、幹 ${byTrunk}、線 ${byLine}`);
                }
                if (!paint.showsArrow) wrong.push(`${round}: ${line.route.key} の矢じりがない`);
            }
        });
        expect(wrong.slice(0, 5)).toEqual([]);
    });

    test.each(SEEDS)('縁取りは、1 か所に 1 本までで、ツリーの線の通る所には付かない。ほかの線から 12px 離れた所には必ず付く (種 %i)', (seed) => {
        const wrong: string[] = [];
        let count = 0;
        eachScene(seed, isDown, (scene, random, round) => {
            const { looks, paints } = paintsOf(scene, (line) => ({ opacity: faintOf(line), hasCasing: !isTree(line) && random() < 0.9 }), random() < 0.5);
            const casingAt = (line: DrawnRoute, at: number): boolean | null => visibleAt((paints.get(line.route.key) as LinePaint).casingDashes, at);
            for (const line of scene.lines.filter((own) => !isTree(own))) {
                const places = placesOf(line).map((place) => {
                    const passing = scene.lines.flatMap((other) => passesAt(other, place).map((at) => ({ other, at })));
                    return { ...place, passing, isAlone: passing.length === 1 };
                });
                const hasCasing = looks.get(line.route.key)?.hasCasing;
                for (const { at, passing, isAlone } of places) {
                    const cased = passing.map(({ other, at: own }) => (isTree(other) ? false : casingAt(other, own)));
                    if (cased.includes(null)) continue;
                    const drawn = cased.filter(Boolean).length;
                    if (drawn > 1 || (drawn > 0 && passing.some(({ other }) => isTree(other)))) wrong.push(`${round}: ${line.route.key} の ${at.toFixed(2)} に縁取りが ${drawn} 本`);
                    const isFar = isAlone && places.every((other) => other.isAlone || Math.abs(other.at - at) > 12 + STEP);
                    if (!isFar) continue;
                    count += 1;
                    if (casingAt(line, at) !== hasCasing) wrong.push(`${round}: ${line.route.key} の ${at.toFixed(2)} の縁取りは ${!hasCasing}`);
                }
            }
        });
        expect(count).toBeGreaterThan(ROUNDS);
        expect(wrong.slice(0, 5)).toEqual([]);
    });
});

// 離れた所に 3 つのまとまりを置く。1 本の見た目を変えても、離れたまとまりの塗り方は変わらない
test.each(SEEDS)('線の見た目を変えて、そのまわりだけを決め直した塗り方は、全部を決め直した塗り方と同じ (種 %i)', (seed) => {
    const random = randomFrom(seed);
    let kept = 0;
    for (let round = 0; round < ROUNDS; round++) {
        // 整数でない座標では、点で触れるだけの所が、長さの計算の誤差で短く重なって見える
        const side = random();
        const scenes = [0, 1, 2].map((index) => {
            const { lines, order } = sceneOf(random, false);
            const move: Point = [index * 1000 + side, side / 3];
            const named = (key: string): string => `${index}-${key}`;
            return {
                lines: lines.map(({ route, drawn, until }): DrawnRoute => {
                    const points = route.points.map(([x, y]): Point => [x + move[0], y + move[1]]);
                    return { route: { ...route, key: named(route.key), points }, drawn: shifted(drawn, points, move), until };
                }),
                order: order.map(({ key, part }) => ({ key: named(key), part })),
            };
        });
        const scene: Scene = { lines: scenes.flatMap(({ lines }) => lines), order: scenes.flatMap(({ order }) => order) };
        const isShaded = random() < 0.7;
        const styles = new Map(scene.lines.map((line): [string, Partial<LineLook>] => [line.route.key, { opacity: isShaded ? pick(random, [0.1, 0.3, 1]) : 1, hasCasing: !isTree(line) && random() < 0.7, isSelected: random() < 0.1 }]));
        const dress = ({ route }: DrawnRoute): Partial<LineLook> => styles.get(route.key) ?? {};
        const before = paintsOf(scene, dress, isShaded);
        for (const line of [pick(random, scene.lines), pick(random, scene.lines)].slice(0, 1 + Math.floor(random() * 2))) {
            styles.set(line.route.key, { ...dress(line), width: 3, ...(isShaded ? { opacity: 0.45 } : {}), hasCasing: !isTree(line) && random() < 0.7 });
        }
        const after = paintsOf(scene, dress, isShaded);
        const parts = scene.order.map(({ key, part }): PaintedPart => ({ look: after.looks.get(key) as LineLook, part }));
        const fresh = repaints(parts, isShaded, before.looks);
        kept += scene.lines.length - fresh.size;
        expect(new Map([...before.paints, ...fresh]), `${round} 組目`).toEqual(after.paints);
    }
    expect(kept).toBeGreaterThan(ROUNDS);
});
