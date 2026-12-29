// 線を引くドラッグの途中の線 (draftOf): 重ねる前と、重ねた相手の入る所、合流、図の倍率
import { describe, expect, test } from 'vitest';
import type { PlacedEdge, Rect } from '../src/layout/layout';
import type { Direction } from '../src/model/model';
import { draftOf, type DraftDiagram, type DraftEnd } from '../src/view/edges/draft';
import type { Point } from '../src/view/edges/polyline';
import { commandsIn, cornersIn, randomFrom, slantedIn } from './edge-parts-common';

const PADDING = 8;
// 題の 1 行目の真ん中の、ノードの上の端からの高さ
const TITLE = 10;

interface Scene {
    rects: Record<number, [x: number, y: number, width?: number, height?: number]>;
    direction?: Direction;
    // 図の向きと違う向きに並ぶノード
    turned?: number[];
    groups?: Record<string, { members: number[]; direction?: Direction }>;
    parents?: Record<number, number>;
    // 図に出ている矢印の、始点と終点
    arrows?: Array<[number, number]>;
    // 詳細を開いていて、矢印が題の真ん中より 4px 上に入るノード
    lifted?: number[];
    transform?: DraftDiagram['transform'];
}

function diagramOf({ rects, direction = 'LR', turned = [], groups = {}, parents = {}, arrows = [], lifted = [], transform = { x: 0, y: 0, k: 1 } }: Scene): DraftDiagram {
    const placed = new Map(Object.entries(rects).map(([id, [x, y, width = 96, height = 20]]): [number, Rect] => [Number(id), { x, y, width, height }]));
    const other: Direction = direction === 'LR' ? 'TB' : 'LR';
    const at = (id: number): Rect => placed.get(id) as Rect;
    const edge = ([source, target]: [number, number]): PlacedEdge => {
        const [from, to] = [at(source), at(target)];
        return {
            edge: { kind: 'depends', source, target, memberRelationIndexes: [], proxied: false, excludedFromLayout: false },
            source: direction === 'TB' ? [from.x + from.width / 2, from.y + from.height] : [from.x + from.width, from.y + from.height],
            target: direction === 'TB' ? [to.x + to.width / 2, to.y - 4] : [to.x, to.y + TITLE],
            isLayoutLink: false,
            direction,
        };
    };
    return {
        transform,
        rects: placed,
        padding: PADDING,
        direction,
        groups: Object.entries(groups).map(([id, group]) => ({ id, boundary: true, ...(group.direction ? { direction: group.direction } : {}) })),
        groupsOf: new Map([...placed.keys()].map((id) => [id, Object.keys(groups).filter((name) => groups[name]?.members.includes(id))])),
        directionOf: (id) => (turned.includes(id) ? other : direction),
        parentOf: (id) => parents[id],
        edges: arrows.map(edge),
        entryOf: (id, rect, along) => (along === 'TB' ? [rect.x + rect.width / 2, rect.y - 4] : [rect.x, rect.y + TITLE - (lifted.includes(id) ? 4 : 0)]),
        titleOf: (_id, rect) => rect.y + TITLE,
    };
}

// 角を丸める前の点。d は終わりの点から書いてあるので、始点からの並びに直す
const cornersFrom = (d: string): Point[] => cornersIn(d).reverse();

function pointsOf(scene: Scene, sources: number[], end: DraftEnd): Point[][] {
    const draft = draftOf(sources, end, diagramOf(scene));
    expect(draft).not.toBeNull();
    return draft!.paths.map(cornersFrom);
}

const lineOf = (scene: Scene, source: number, end: DraftEnd): Point[] => pointsOf(scene, [source], end)[0] as Point[];

describe('どのノードにも重ねていない間は、3 つの線分でマウスカーソルへ', () => {
    test('左から右のノードは、箱の右の辺の真ん中から右へ出る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116] } };
        expect(lineOf(scene, 1, { x: 200, y: 200 })).toEqual([[108, 10], [176, 10], [176, 200], [200, 200]]);
        // 後ろにいても、12px 出てから曲がる
        expect(lineOf(scene, 1, { x: 60, y: 200 })).toEqual([[108, 10], [120, 10], [120, 200], [60, 200]]);
    });

    test('上から下のノードは、箱の下の辺の真ん中から下へ出る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116] }, direction: 'TB' };
        expect(lineOf(scene, 1, { x: 200, y: 300 })).toEqual([[58, 20], [58, 276], [200, 276], [200, 300]]);
        expect(lineOf(scene, 1, { x: 200, y: -60 })).toEqual([[58, 20], [58, 32], [200, 32], [200, -60]]);
        expect(lineOf(scene, 1, { x: 58, y: 200 })).toEqual([[58, 20], [58, 200]]);
    });

    test('向きの違うノードから合流させるときは、始点ごとの向きで出る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [0, 100, 96] }, turned: [2] };
        expect(pointsOf(scene, [1, 2], { x: 300, y: 300 })).toEqual([
            [[108, 10], [276, 10], [276, 300], [300, 300]],
            [[48, 120], [48, 276], [300, 276], [300, 300]],
        ]);
    });
});

describe('重ねた相手の入る所', () => {
    test('左から右の図: 矩形の左の端の、題の真ん中へ右向きに入る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [300, 100] } };
        expect(lineOf(scene, 1, { node: 2 })).toEqual([[108, 10], [276, 10], [276, 110], [300, 110]]);
    });

    test('詳細を開いていてツリーの線も入る相手には、その 4px 上に入る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [300, 100, 96, 60] }, lifted: [2] };
        expect(lineOf(scene, 1, { node: 2 }).at(-1)).toEqual([300, 106]);
        expect(lineOf({ ...scene, lifted: [] }, 1, { node: 2 }).at(-1)).toEqual([300, 110]);
    });

    test('左から右の図で後ろにいる相手へも、左へ回って右向きに入る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [-200, 100] } };
        expect(lineOf(scene, 1, { node: 2 })).toEqual([[108, 10], [120, 10], [120, 60], [-224, 60], [-224, 110], [-200, 110]]);
    });

    test('上から下の図: 上の辺の中央の 4px 上へ、下向きに入る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [200, 100] }, direction: 'TB' };
        expect(lineOf(scene, 1, { node: 2 })).toEqual([[58, 20], [58, 72], [248, 72], [248, 96]]);
    });

    test('上から下の図で今は上にいる相手も、離すと始点の下へ動くので、上から入る', () => {
        const scene: Scene = { rects: { 1: [0, 200], 2: [200, 0] }, direction: 'TB' };
        expect(lineOf(scene, 1, { node: 2 })).toEqual([[48, 220], [48, 232], [148, 232], [148, -28], [248, -28], [248, -4]]);
    });

    test('枠の順が決まっていて、離しても上に残る相手へは、下の辺の中央の 12px 右へ下から入る', () => {
        const scene: Scene = {
            rects: { 1: [0, 0], 2: [200, 0], 3: [200, 200], 4: [0, 200] },
            direction: 'TB',
            groups: { design: { members: [1, 2] }, build: { members: [3, 4] } },
        };
        const above: Point[] = [[48, 220], [48, 232], [260, 232], [260, 24]];
        expect(lineOf({ ...scene, arrows: [[1, 3]] }, 4, { node: 2 })).toEqual(above);
        // 順を決める線がなければ、相手の枠ごと下へ動く
        expect(lineOf(scene, 4, { node: 2 }).at(-1)).toEqual([248, -4]);
        // すでに上へ戻っている線は、順を決めていない
        expect(lineOf({ ...scene, arrows: [[3, 1]] }, 1, { node: 4 }).at(-1)).toEqual([48, 196]);
    });

    test('メンバーを一部だけ分け合う枠は、ひとまとまりに動かないので、相手は始点の下へ動く', () => {
        const scene: Scene = {
            rects: { 1: [0, 0], 2: [200, 0], 3: [0, 100], 4: [200, 100] },
            direction: 'TB',
            groups: { design: { members: [2, 3, 4] }, build: { members: [1, 2, 4] } },
            arrows: [[1, 3]],
        };
        expect(lineOf(scene, 2, { node: 1 }).at(-1)).toEqual([48, -4]);
        // 分け合っていなければ、始点の枠ごと相手の下に残る
        expect(lineOf({ ...scene, groups: { design: { members: [2, 3, 4] } } }, 2, { node: 1 }).at(-1)).toEqual([60, 24]);
    });

    test('上から下の図の、左から右の枠: 上に兄弟がいる子へは、右の端の題の高さに左向きに入る', () => {
        const scene: Scene = {
            rects: { 1: [0, 0, 116], 2: [200, 100], 3: [200, 130] },
            direction: 'TB',
            turned: [2, 3],
            groups: { build: { members: [2, 3], direction: 'LR' } },
            parents: { 2: 9, 3: 9 },
        };
        expect(lineOf(scene, 1, { node: 3 })).toEqual([[58, 20], [58, 32], [320, 32], [320, 140], [296, 140]]);
        // いちばん上の子は、上から入れる
        expect(lineOf(scene, 1, { node: 2 }).at(-1)).toEqual([248, 96]);
    });

    test('左から右の図の、上から下の枠: 左の兄弟とのすき間が 18px より狭ければ、すき間の真ん中を上がって入る', () => {
        const scene = (x: number): Scene => ({
            rects: { 1: [0, 0, 116], 2: [200, 60, 100], 3: [x, 60, 100] },
            turned: [2, 3],
            groups: { build: { members: [2, 3], direction: 'TB' } },
        });
        expect(lineOf(scene(305), 1, { node: 3 })).toEqual([[108, 10], [120, 10], [120, 112], [302.5, 112], [302.5, 70], [309, 70]]);
        expect(lineOf(scene(330), 1, { node: 3 })).toEqual([[108, 10], [306, 10], [306, 70], [330, 70]]);
    });

    test('枠の中どうしの線は、枠の向きで入る', () => {
        const scene: Scene = { rects: { 2: [200, 60, 100], 3: [305, 160, 100] }, turned: [2, 3], groups: { build: { members: [2, 3], direction: 'TB' } } };
        expect(lineOf(scene, 2, { node: 3 })).toEqual([[250, 80], [250, 132], [355, 132], [355, 156]]);
        // ひとまとまりに置けず、書いた向きが効いていない枠
        expect(lineOf({ ...scene, turned: [] }, 2, { node: 3 }).at(-1)).toEqual([305, 170]);
    });
});

describe('合流', () => {
    test('いちばん前の始点より先の、同じ縦の線に集まる', () => {
        const scene = (x: number): Scene => ({ rects: { 1: [0, 0, 116], 2: [0, 40, 56], 3: [x, 100] } });
        expect(pointsOf(scene(300), [1, 2], { node: 3 })).toEqual([
            [[108, 10], [276, 10], [276, 110], [300, 110]],
            [[48, 50], [276, 50], [276, 110], [300, 110]],
        ]);
        expect(pointsOf(scene(140), [1, 2], { node: 3 }).map((points) => points[1]?.[0])).toEqual([120, 120]);
    });

    test('後ろの相手へは、相手に近い始点の線に集まってから回る', () => {
        const scene: Scene = { rects: { 1: [0, 0, 116], 2: [0, 40, 56], 3: [-200, 100] } };
        expect(pointsOf(scene, [1, 2], { node: 3 })).toEqual([
            [[108, 10], [120, 10], [120, 80], [-224, 80], [-224, 110], [-200, 110]],
            [[48, 50], [120, 50], [120, 80], [-224, 80], [-224, 110], [-200, 110]],
        ]);
    });
});

test('合流の線は、集まってからの d が 1 文字も違わない (破線の切れ目がそろう)', () => {
    const { paths } = draftOf([1, 2], { node: 3 }, diagramOf({ rects: { 1: [0, 0, 116], 2: [0, 40, 56], 3: [300, 100] } })) as { paths: string[] };
    expect(paths).toEqual(['M300,110L282,110Q276,110 276,104L276,16Q276,10 270,10L108,10', 'M300,110L282,110Q276,110 276,104L276,56Q276,50 270,50L48,50']);
});

test.each([0.5, 1, 2])('倍率 %d: 角の半径と、終わりの点の相手からのずれが、図の線と同じ割合になる', (k) => {
    const draft = draftOf([1], { node: 2 }, diagramOf({ rects: { 1: [0, 0, 116], 2: [300, 100] }, transform: { x: 30, y: -20, k } }));
    const at = ([x, y]: Point): Point => [30 + x * k, -20 + y * k];
    expect(draft?.scale).toBe(k);
    expect([draft?.end.x, draft?.end.y]).toEqual(at([300, 110]));
    expect(cornersFrom(draft?.paths[0] ?? '')).toEqual(([[108, 10], [276, 10], [276, 110], [300, 110]] as Point[]).map(at));
    const [, enter, arc] = commandsIn(draft?.paths[0] ?? '');
    expect(enter?.numbers).toEqual(at([282, 110]));
    expect(arc?.numbers).toEqual([...at([276, 110]), ...at([276, 104])]);
});

test('図にないノードからも、図にないノードへも引かない', () => {
    const diagram = diagramOf({ rects: { 1: [0, 0], 2: [300, 100] } });
    expect(draftOf([1], { node: 7 }, diagram)).toBeNull();
    expect(draftOf([7], { node: 2 }, diagram)).toBeNull();
    expect(draftOf([1, 7], { node: 2 }, diagram)?.paths).toHaveLength(1);
});

test('どこからどこへ引いても、斜めの線分がなく、始点から終わりの点へつながる', () => {
    const random = randomFrom(13);
    const between = (low: number, high: number): number => low + random() * (high - low);
    for (let round = 0; round < 500; round++) {
        const rects: Scene['rects'] = Object.fromEntries([1, 2, 3, 4, 5].map((id) => [id, [between(-400, 400), between(-400, 400), between(20, 200), between(20, 90)]]));
        const direction: Direction = random() < 0.5 ? 'LR' : 'TB';
        const scene: Scene = { rects, direction, turned: [3, 4], groups: { inner: { members: [3, 4], direction: direction === 'LR' ? 'TB' : 'LR' } }, transform: { x: between(-50, 50), y: between(-50, 50), k: between(0.3, 3) } };
        const end: DraftEnd = random() < 0.3 ? { x: between(-400, 400), y: between(-400, 400) } : { node: 1 + Math.floor(random() * 2) * 2 };
        const draft = draftOf([2, 4, 5], end, diagramOf(scene));
        for (const d of draft?.paths ?? []) {
            const points = cornersFrom(d);
            expect(slantedIn(points), d).toBe(0);
            expect(points.at(-1)?.[0], d).toBeCloseTo(draft?.end.x ?? NaN, 1);
            expect(points.at(-1)?.[1], d).toBeCloseTo(draft?.end.y ?? NaN, 1);
        }
        expect(draft?.paths).toHaveLength(3);
    }
});
