// 残像 (消えたノードと、動いたノードの元の場所) を入れた配置を確かめる。
// 基準は「残像を本物のノードとして Markdown に書いたドキュメント」の配置で、差し込み方、グループ、線の渡し方はこのテストが別に組み立てる。
// 木、グループ、線、開閉を乱数で作り、全部のノードの位置と枠が基準と 1 つも違わないことを見る
import { describe, expect, it } from 'vitest';
import { visibleDiff, type NodeRef, type NodeSide, type Place } from '../src/diff/diff';
import type { LayoutInput } from '../src/layout/input-types';
import { layoutDocument, type FramePlace, type Rect, type RouteAnchor } from '../src/layout/layout';
import { renderDocument, type GraphModel } from '../src/model/model';
import type { OutlineNode } from '../src/parse/document';
import { layoutWithGhosts, planGhosts, shownGhosts, type GhostPlan } from '../src/view/diff/ghosts';
import { prepareViewDiff, type ViewDiff } from '../src/view/diff/prepare';

type Rendered = ReturnType<typeof renderDocument>;

// 名前だけで決まる大きさ。残像と本物を同じ名前で書けば、同じ大きさになる
const sizeOf = (name: string): [number, number] => {
    let seed = 7;
    for (const letter of name) seed = (seed * 31 + letter.charCodeAt(0)) % 1009;
    return name === '' ? [0, 0] : [30 + (seed % 90), 20 + (seed % 3) * 18];
};

const inputOf = ({ parsed, model }: Rendered, folded: number[], nameOf: (node: OutlineNode) => string = (node) => node.refText): LayoutInput => ({
    name: 'test',
    nodes: parsed.nodes.map((node) => {
        const [width, height] = sizeOf(nameOf(node));
        return { id: node.id, label: node.refText, width, height, groups: node.groups };
    }),
    treeEdges: parsed.nodes.flatMap((node) => (node.parent === null ? [] : [{ source: node.parent, target: node.id }])),
    relations: model.relations,
    suppressRootLine: model.suppressRootLine,
    folded,
});

const directionOf = (model: GraphModel): { direction?: 'LR' | 'TB' } => (model.direction === undefined ? {} : { direction: model.direction });

const foldable = (nodes: OutlineNode[], ids: Iterable<number>): number[] => [...ids].filter((id) => nodes.some((node) => node.parent === id));

const seenIn = (view: ViewDiff, nodes: OutlineNode[], folded: number[]) => visibleDiff(view.diff, { nodes, folded, detailsHidden: [], tagsHidden: [] });

interface Arranged {
    view: ViewDiff;
    next: Rendered;
    plan: GhostPlan | null;
    shown: Set<number>;
    layout: ReturnType<typeof layoutWithGhosts>;
}

function arrange(before: string, after: string, closed: Iterable<number> = []): Arranged {
    const view = prepareViewDiff(before, after);
    const next = renderDocument(after, {});
    const folded = foldable(next.parsed.nodes, closed);
    const plan = planGhosts(view, next.parsed.nodes, next.model);
    if (plan === null) throw new Error('残像のない例');
    const shown = shownGhosts(plan, seenIn(view, next.parsed.nodes, folded));
    const layout = layoutWithGhosts(inputOf(next, folded), next.model, directionOf(next.model), plan, { shown, sizeOf: (ghost) => sizeOf(ghost.node.refText) });
    return { view, next, plan, shown, layout };
}

// 図の並びを、後の番号か、残像 (前の番号を負にしたもの) の列で書く。差分のデータの場所だけから組み立てる
interface Drawn {
    id: number;
    parent: number | null;
}
const idOf = ({ side, id }: NodeSide): number => (side === 'next' ? id : -id);
const keyOf = (parent: number | null, after: number | null): string => `${parent}|${after}`;
function drawnOrder({ diff }: ViewDiff, nodes: OutlineNode[]): Drawn[] {
    const ends = (ref: NodeRef | null): number | null => (ref === null ? null : idOf(ref));
    const spots = new Map<string, number>();
    const put = (place: Place, baseId: number): void => void spots.set(keyOf(ends(place.parent), ends(place.after)), -baseId);
    for (const node of diff.removed) if (node.counted) put(node.at, node.baseId);
    for (const node of diff.nodes) if (node.move && node.baseId !== null) put(node.move.from, node.baseId);
    const order: Drawn[] = [];
    const walk = (parent: number | null): void => {
        const real = parent === null || parent > 0 ? nodes.filter((node) => node.parent === parent).map(({ id }) => id) : [];
        let after: number | null = null;
        const add = (id: number): void => {
            order.push({ id, parent });
            walk(id);
            after = id;
        };
        const addGhosts = (): void => {
            for (let ghost = spots.get(keyOf(parent, after)); ghost !== undefined; ghost = spots.get(keyOf(parent, after))) add(ghost);
        };
        addGhosts();
        for (const id of real) {
            add(id);
            addGhosts();
        }
    };
    walk(null);
    return order;
}

// 残像の入るグループ: 描くときの親が入っている、両隣の本物の兄弟が入っている、前に入っていて隣の本物の兄弟のどちらかが入っている。
// 兄弟は、columnOf の値 (同じ列に並ぶ印) が同じもの
function ghostGroups(order: Drawn[], view: ViewDiff, next: Rendered, columnOf: (id: number) => number | null | undefined): Map<number, string[]> {
    const groups = new Map<number, string[]>([...next.model.groupsOf].map(([id, ids]) => [id, [...ids]]));
    for (const { id, parent } of order) {
        if (id > 0) continue;
        const family = order.filter((item) => columnOf(item.id) === columnOf(id)).map((item) => item.id);
        const at = family.indexOf(id);
        const above = family.slice(0, at).filter((other) => other > 0).at(-1);
        const below = family.slice(at + 1).find((other) => other > 0);
        const inside = (other: number | null | undefined, group: string): boolean => other !== null && other !== undefined && (groups.get(other) ?? []).includes(group);
        const own = next.model.groups
            .map((group) => group.id)
            .filter(
                (group) =>
                    inside(parent, group) ||
                    (inside(above, group) && inside(below, group)) ||
                    ((view.base.model.groupsOf.get(-id) ?? []).includes(group) && (inside(above, group) || inside(below, group))),
            );
        groups.set(id, own);
    }
    return groups;
}

// ---- 乱数で作るドキュメント ----

function randomOf(seed: number): () => number {
    let state = seed + 1;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return ((state >>> 8) % 65536) / 65536;
    };
}

interface Item {
    key: string;
    groups: string[];
    children: Item[];
}
interface Doc {
    root: Item;
    lines: Array<[string, string]>;
}
interface Style {
    direction: 'TB' | null;
    // グループの中の並べ方の向き
    inner?: 'TB';
    grouped: boolean;
    kind: 'chain' | 'depends' | 'join';
}

const itemsOf = (root: Item): Item[] => [root, ...root.children.flatMap(itemsOf)];

function write({ root, lines }: Doc, { direction, inner, grouped, kind }: Style): string {
    const head = ['---', 'markdag:'];
    if (direction !== null) head.push(`    direction: ${direction}`);
    const written = inner === undefined ? '' : `, direction: ${inner}`;
    if (grouped) head.push('    groups:', `        a: { boundary: true${written} }`, `        b: { boundary: true${written} }`);
    // 合流は、同じ行き先へ入る線を 1 行に書く (集約点を作る)。残像への線は 1 本ずつ別の行にする
    const rows = new Map<string, string[]>();
    for (const [source, target] of lines) {
        const row = kind === 'join' && !target.startsWith('g') ? target : `${source}>${target}`;
        rows.set(row, [...(rows.get(row) ?? []), source]);
    }
    const targetOf = (row: string): string => row.slice(row.indexOf('>') + 1);
    if (lines.length > 0) head.push('    relations:', `        ${kind}:`, ...[...rows].map(([row, sources]) => `            - ${sources.map((source) => `$${source}`).join(' & ')} --> $${targetOf(row)}`));
    head.push('    legend: { display: [] }', '---', '');
    const marks = ({ key, groups }: Item): string => `${key}${groups.map((group) => ` %${group}`).join('')} $${key}`;
    const body: string[] = [`# ${marks(root)}`, ''];
    const walk = (items: Item[], depth: number): void => {
        for (const item of items) {
            body.push(`${'    '.repeat(depth)}- ${marks(item)}`);
            walk(item.children, depth + 1);
        }
    };
    walk(root.children, 0);
    return [...head, ...body, ''].join('\n');
}

function randomPair(seed: number, style: Style): { before: Doc; after: Doc; folded: Set<string> } {
    const random = randomOf(seed);
    const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)] as T;
    let count = 0;
    const make = (): Item => ({ key: `n${(count += 1)}`, groups: style.grouped && random() < 0.35 ? [pick(['a', 'b'])] : [], children: [] });
    const root: Item = { ...make(), groups: [] };
    const size = 4 + Math.floor(random() * 16);
    for (let index = 0; index < size; index += 1) {
        const parent = random() < 0.45 ? root : pick(itemsOf(root));
        parent.children.splice(Math.floor(random() * (parent.children.length + 1)), 0, make());
    }
    const keys = itemsOf(root).slice(1).map((item) => item.key);
    const lines: Array<[string, string]> = [];
    for (let index = 0; index < size / 3; index += 1) {
        const target = pick(keys);
        lines.push([pick(keys), target]);
        if (style.kind === 'join') lines.push([pick(keys), target], [pick(keys), target]);
    }
    const distinct = lines.filter(([source, target], index) => source !== target && lines.findIndex((other) => other.join() === [source, target].join()) === index);
    const before: Doc = { root, lines: distinct };

    const edited = structuredClone(root);
    for (let index = 0; index < 1 + random() * 5; index += 1) {
        const items = itemsOf(edited).slice(1);
        if (items.length < 2) break;
        const item = pick(items);
        const parent = itemsOf(edited).find((other) => other.children.includes(item)) as Item;
        const at = parent.children.indexOf(item);
        const act = random();
        if (act < 0.35) parent.children.splice(at, 1);
        else if (act < 0.55) parent.children.splice(at, 1, ...item.children);
        else if (act < 0.8) {
            parent.children.splice(at, 1);
            const target = pick(itemsOf(edited));
            target.children.splice(Math.floor(random() * (target.children.length + 1)), 0, item);
        } else parent.children.splice(at, 0, make());
    }
    const alive = new Set(itemsOf(edited).map((item) => item.key));
    const kept = distinct.filter(([source, target]) => alive.has(source) && alive.has(target) && random() < 0.8);
    const folded = new Set(random() < 0.4 ? [pick([...alive]), pick([...alive])] : []);
    folded.delete('n1');
    return { before, after: { root: edited, lines: kept }, folded };
}

// 残像を本物として書いたドキュメント。残像は、同じ $id が本物にあるので、名前と $id の頭に g を付ける
function reference(order: Drawn[], groups: Map<number, string[]>, view: ViewDiff, next: Rendered, after: Doc, before: Doc, shown: Set<number>): Doc {
    const items = new Map<number, Item>();
    const keyIn = (id: number): string => (id > 0 ? (next.parsed.nodes[id - 1]?.refId ?? '') : `g${view.base.parsed.nodes[-id - 1]?.refId}`);
    const own = new Map(itemsOf(after.root).map((item) => [item.key, item.groups]));
    for (const { id, parent } of order) {
        const item: Item = { key: keyIn(id), groups: id > 0 ? (own.get(keyIn(id)) ?? []) : (groups.get(id) ?? []), children: [] };
        items.set(id, item);
        if (parent !== null) items.get(parent)?.children.push(item);
    }
    const baseId = (key: string): number => view.base.parsed.nodes.find((node) => node.refId === key)?.id ?? 0;
    const matched = new Map(view.diff.matches);
    // 前のモデルが循環として落とした線は、残像を入れた図でも線にならない
    const adopted = view.base.model.relations.map(({ source, target }) => `${source}>${target}`);
    const placeIn = ([source, target]: [string, string]): number => adopted.indexOf(`${baseId(source)}>${baseId(target)}`);
    // 線の道は、先に決まった線に左右されるので、前のモデルと同じ順に書く
    const inOrder = before.lines.filter((line) => placeIn(line) >= 0).sort((a, b) => placeIn(a) - placeIn(b));
    const lines = inOrder.flatMap(([source, target]): Array<[string, string]> => {
        if (!shown.has(-baseId(target))) return [];
        const same = matched.get(baseId(source));
        return [[same === undefined ? `g${source}` : keyIn(same), `g${target}`]];
    });
    return { root: items.get(1) as Item, lines: [...after.lines, ...lines] };
}

const STYLES: Array<[string, Style]> = [
    ['グループなし', { direction: null, grouped: false, kind: 'chain' }],
    ['direction: TB', { direction: 'TB', grouped: false, kind: 'depends' }],
    ['枠つき', { direction: null, grouped: true, kind: 'depends' }],
    ['枠つきの direction: TB', { direction: 'TB', grouped: true, kind: 'chain' }],
    ['合流の集約点がある direction: TB', { direction: 'TB', grouped: true, kind: 'join' }],
    ['枠の中だけ direction: TB', { direction: null, inner: 'TB', grouped: true, kind: 'depends' }],
];

describe('残像を入れた配置は、残像を本物のノードとして書いたドキュメントの配置と一致する', () => {
    it.each(STYLES)('%s: 乱数で作った 250 組', (_name, style) => {
        const tally = { compared: 0, ghosts: 0, lines: 0, folded: 0, frames: 0, aggregates: 0, entries: 0, routed: 0 };
        for (let seed = 0; seed < 250; seed += 1) {
            const { before, after, folded: closedKeys } = randomPair(seed, style);
            const [base, text] = [write(before, style), write(after, style)];
            const view = prepareViewDiff(base, text);
            const next = renderDocument(text, {});
            const { nodes } = next.parsed;
            const folded = foldable(nodes, nodes.filter((node) => closedKeys.has(node.refId ?? '')).map((node) => node.id));
            const plan = planGhosts(view, nodes, next.model);
            const order = drawnOrder(view, nodes);
            if (plan === null) {
                expect(order.every(({ id }) => id > 0)).toBe(true);
                continue;
            }
            const seen = seenIn(view, nodes, folded);
            const shown = shownGhosts(plan, seen);
            const counted = new Set(view.diff.removed.filter((node) => node.counted).map((node) => node.baseId));
            expect([...shown].sort((a, b) => b - a)).toEqual([...seen.removed.filter((id) => counted.has(id)), ...seen.movedFrom].map((id) => -id).sort((a, b) => b - a));

            const nameOf = (id: number): string => (id > 0 ? (nodes[id - 1]?.refText ?? '') : `g${view.base.parsed.nodes[-id - 1]?.refText}`);
            const got = layoutWithGhosts(inputOf(next, folded), next.model, directionOf(next.model), plan, { shown, sizeOf: (ghost) => sizeOf(nameOf(ghost.id)) });

            const at = new Map(order.map(({ id }, index) => [index + 1, id]));
            const position = new Map(order.map(({ id }, index) => [id, index + 1]));
            const layReference = (columnOf: (id: number) => number | null | undefined) => {
                const source = write(reference(order, ghostGroups(order, view, next, columnOf), view, next, after, before, shown), style);
                const real = renderDocument(source, {});
                expect(real.parsed.nodes.map((node) => node.refText)).toEqual(order.map(({ id }) => nameOf(id)));
                return { source, layout: layoutDocument(inputOf(real, folded.map((id) => position.get(id) as number)), real.model, directionOf(real.model)) };
            };
            // グループは、実際に並ぶ列の隣で決める。列は、木の上の隣で決めて 1 度配置したときの、配置上の親で分かる
            const parents = new Map(order.map(({ id, parent }) => [id, parent]));
            const trial = layReference((id) => parents.get(id)).layout.graph.layoutParent;
            const { source, layout: want } = layReference((id) => trial.get(position.get(id) as number));

            const mapped = <T>(values: Map<number, T>): Array<[number, T]> => [...values].map(([id, value]): [number, T] => [at.get(id) as number, value]).sort(([a], [b]) => a - b);
            const sorted = <T>(values: Map<number, T>): Array<[number, T]> => [...values].sort(([a], [b]) => a - b);
            const label = `${seed}\n${base}\n${text}\n${source}`;
            expect(sorted(got.layout.rects), label).toEqual(mapped(want.rects));
            expect(sorted(got.layout.gaps), label).toEqual(mapped(want.gaps));
            expect(sorted(got.layout.nodeDirections), label).toEqual(mapped(want.nodeDirections));
            const framesOf = (frames: typeof want.frames, ids: (id: number) => number) =>
                frames.map(({ group, members, level, outline }) => ({ group: group.id, members: members.map(ids).sort((a, b) => a - b), level, outline }));
            expect(framesOf(got.layout.frames, (id) => id), label).toEqual(framesOf(want.frames, (id) => at.get(id) as number));
            const linesOf = (edges: typeof want.edges, ids: (id: number) => number) =>
                edges.map(({ edge, source, target, points }) => ({ ends: [edge.kind, ids(edge.source), ids(edge.target)].join(), source, target, points })).sort((a, b) => (a.ends < b.ends ? -1 : 1));
            expect(linesOf([...got.layout.edges, ...got.ghostEdges], (id) => id), label).toEqual(linesOf(want.edges, (id) => at.get(id) as number));
            expect(sorted(got.layoutParent), label).toEqual(mapped(new Map([...want.graph.layoutParent].map(([child, parent]) => [child, at.get(parent) as number]))));

            const joinsOf = ({ aggregates, edges }: Pick<typeof want, 'aggregates' | 'edges'>, ids: (id: number) => number) =>
                aggregates
                    .map(({ key, target, sources, edges: members, commonParent, ...rest }) => ({
                        ...rest,
                        origin: key.slice(0, key.lastIndexOf('>')),
                        // キーの終わりに書いてある行き先の番号
                        written: ids(Number(key.slice(key.lastIndexOf('>') + 1))),
                        target: ids(target),
                        sources: sources.map(ids),
                        commonParent: ids(commonParent),
                        edges: members.map((index) => [ids(edges[index]?.edge.source as number), ids(edges[index]?.edge.target as number)]),
                    }))
                    .sort((a, b) => (a.origin < b.origin ? -1 : 1));
            expect(joinsOf(got.layout, (id) => id), label).toEqual(joinsOf(want, (id) => at.get(id) as number));
            const own = (id: number): number => at.get(id) as number;
            // 残像へ入る線は別の配列に分かれて添字が変わるので、添字の先の線の両端で比べる
            // 線や点が一緒に動く相手と、枠を指す所にもノードの番号が入る
            const withEnds = (routing: typeof want.routing, edges: typeof want.edges, ghostEdges: typeof want.edges, ids: (id: number) => number) => {
                const placeOf = <T extends FramePlace>(place: T): T => ({ ...place, member: ids(place.member) });
                const onOf = (on: RouteAnchor['on']): RouteAnchor['on'] => ('node' in on ? { node: ids(on.node) } : 'frame' in on ? { frame: placeOf(on.frame) } : on);
                const anchorOf = (anchor: RouteAnchor | null): RouteAnchor | null => anchor && { ...anchor, on: onOf(anchor.on) };
                return {
                    ...routing,
                    lines: routing.lines.map(({ edge, ghost, ...line }) => {
                        const placed = (edge === undefined ? ghostEdges[ghost as number] : edges[edge]) as (typeof want.edges)[number];
                        const [anchors, startAnchors, endAnchors] = [line.anchors, line.startAnchors, line.endAnchors].map((list) => list.map(anchorOf));
                        return { ...line, anchors, startAnchors, endAnchors, ends: [placed.edge.kind, ids(placed.edge.source), ids(placed.edge.target)].join() };
                    }),
                    joins: routing.joins.map((join) => ({ ...join, xAnchor: anchorOf(join.xAnchor), yAnchor: anchorOf(join.yAnchor) })),
                    labelShifts: routing.labelShifts.map(placeOf),
                };
            };
            tally.routed += want.routing.lines.length;
            expect(want.routing.lines.length, label).toBe(want.edges.length);
            expect(withEnds(got.layout.routing, got.layout.edges, got.ghostEdges, (id) => id), label).toEqual({
                ...withEnds(want.routing, want.edges, [], own),
                frameEntries: want.routing.frameEntries.map((entry) => ({ ...entry, member: own(entry.member), parent: own(entry.parent), roots: entry.roots.map(own) })),
            });

            tally.entries += want.routing.frameEntries.length;
            tally.aggregates += got.layout.aggregates.length;
            tally.compared += 1;
            tally.ghosts += shown.size;
            tally.lines += got.ghostEdges.filter(({ edge }) => edge.kind !== 'tree').length;
            tally.folded += Number(folded.length > 0);
            tally.frames += got.layout.frames.length;
        }
        // 比べた中に、残像、残像への線、閉じた枝、枠が十分に入っている
        expect(tally.compared).toBeGreaterThan(200);
        expect(tally.ghosts).toBeGreaterThan(400);
        expect(tally.lines).toBeGreaterThan(40);
        expect(tally.routed).toBeGreaterThan(3000);
        expect(tally.folded).toBeGreaterThan(30);
        expect(tally.frames > 100).toBe(style.grouped);
        expect(tally.aggregates > 50).toBe(style.kind === 'join');
        expect(tally.entries > 20).toBe(style.inner === 'TB');
    }, 60_000);

    it('外へ渡す欄 (graph、edges、aggregates) に、残像の番号が入らない。閉じた枝は、後のドキュメントに子のあるノードだけ', () => {
        for (const [, style] of STYLES) {
            for (let seed = 0; seed < 60; seed += 1) {
                const { before, after } = randomPair(seed, style);
                const view = prepareViewDiff(write(before, style), write(after, style));
                const next = renderDocument(write(after, style), {});
                const plan = planGhosts(view, next.parsed.nodes, next.model);
                if (plan === null) continue;
                const shown = shownGhosts(plan, seenIn(view, next.parsed.nodes, []));
                const input = inputOf(next, []);
                const { layout, ghostEdges } = layoutWithGhosts(input, next.model, directionOf(next.model), plan, { shown, sizeOf: () => [40, 20] });
                const plain = layoutDocument(input, next.model, directionOf(next.model));
                expect(layout.graph).toEqual(plain.graph);
                expect(layout.edges.map(({ edge }) => edge)).toEqual(plain.edges.map(({ edge }) => edge));
                expect(layout.aggregates.map(({ key, target, sources, edges }) => ({ key, target, sources, edges }))).toEqual(
                    plain.aggregates.map(({ key, target, sources, edges }) => ({ key, target, sources, edges })),
                );
                for (const { edge } of ghostEdges) expect(edge.target).toBeLessThan(0);
                expect([...layout.rects.keys()].every((id) => id !== 0)).toBe(true);
                expect(new Set([...layout.rects.keys()].filter((id) => id < 0))).toEqual(shown);
            }
        }
    });

    it('枠は、残像で割れない: 残像のない配置で 1 つの枠にいたノードは、残像を入れても 1 つの枠にいる', () => {
        let mixed = 0;
        for (const [, style] of STYLES.filter(([, { grouped }]) => grouped)) {
            for (let seed = 0; seed < 400; seed += 1) {
                const { before, after, folded: closedKeys } = randomPair(seed, style);
                const view = prepareViewDiff(write(before, style), write(after, style));
                const next = renderDocument(write(after, style), {});
                const { nodes } = next.parsed;
                const plan = planGhosts(view, nodes, next.model);
                if (plan === null) continue;
                const folded = foldable(nodes, nodes.filter((node) => closedKeys.has(node.refId ?? '')).map((node) => node.id));
                const shown = shownGhosts(plan, seenIn(view, nodes, folded));
                const input = inputOf(next, folded);
                const { layout } = layoutWithGhosts(input, next.model, directionOf(next.model), plan, { shown, sizeOf: () => [40, 20] });
                const plain = layoutDocument(input, next.model, directionOf(next.model));
                for (const { group, members } of plain.frames) {
                    const holds = layout.frames.some((frame) => frame.group.id === group.id && members.every((id) => frame.members.includes(id)));
                    expect(holds, `${style.direction} ${seed} ${group.id}: ${members}\n${write(before, style)}\n${write(after, style)}`).toBe(true);
                }
                mixed += layout.frames.filter(({ members }) => members.some((id) => id < 0) && members.some((id) => id > 0)).length;
            }
        }
        expect(mixed).toBeGreaterThan(200);
    }, 60_000);
});

const HEAD = '---\nmarkdag: {}\n---\n';
const rectOf = ({ layout }: Arranged, id: number): Rect => {
    const rect = layout.layout.rects.get(id);
    if (!rect) throw new Error(`${id} の矩形がない`);
    return rect;
};
const nameOf = ({ view, next }: Arranged, id: number): string => (id > 0 ? (next.parsed.nodes[id - 1]?.refText ?? '') : `-${view.base.parsed.nodes[-id - 1]?.refText}`);
// 図に出ているものを、上から下への順に書く。左から右の図で、同じ列にあるもの同士の順が分かる
const columns = (arranged: Arranged): string[] => {
    const rows = [...arranged.layout.layout.rects].map(([id, rect]) => ({ name: nameOf(arranged, id), ...rect }));
    const xs = [...new Set(rows.map((row) => row.x))].sort((a, b) => a - b);
    return xs.map((x) => rows.filter((row) => row.x === x).sort((a, b) => a.y - b.y).map((row) => row.name).join(' '));
};

describe('残像の場所', () => {
    it('枝ごと消えたら、枝の形のまま残る', () => {
        const found = arrange(`${HEAD}# 計画\n\n- 設計\n    - 画面\n    - 保存\n- 実装\n`, `${HEAD}# 計画\n\n- 実装\n`);
        expect(columns(found)).toEqual(['計画', '-設計 実装', '-画面 -保存']);
    });

    it('親ごと別の所へ動いたら、元の場所には親の残像だけが残り、配下は付かない', () => {
        const found = arrange(`${HEAD}# 計画\n\n- 設計\n    - 画面\n    - 保存\n- 実装\n    - 部品\n`, `${HEAD}# 計画\n\n- 実装\n    - 部品\n    - 設計\n        - 画面\n        - 保存\n`);
        expect(found.view.diff.nodes.filter((node) => node.move).map((node) => node.label)).toEqual(['設計']);
        expect(columns(found)).toEqual(['計画', '-設計 実装', '部品 設計', '画面 保存']);
        expect([...(found.plan?.ghosts.values() ?? [])].map(({ kind }) => kind)).toEqual(['moved']);
    });

    it('原文が空になったら、名前のないルートの下に、前の図の形がそのまま残る', () => {
        const found = arrange(`${HEAD}# 計画\n\n- 設計\n    - 画面\n- 実装\n`, '');
        expect(found.next.parsed.nodes).toHaveLength(1);
        expect(columns(found)).toEqual(['', '-計画', '-設計 -実装', '-画面']);
    });

    it('題が消えて最上位が 1 つになったら、題の残像は後のルートと同じ階層に並ぶ。後のルートを閉じても残る', () => {
        const before = `${HEAD}# 計画\n\n## 設計\n\n- 画面\n`;
        const after = `${HEAD}# 設計\n\n- 画面\n`;
        const found = arrange(before, after);
        // 設計は別の親 (なし) へ動いたので、元の場所の残像が、題の残像の下に付く
        expect([...found.shown].map((id) => nameOf(found, id))).toEqual(['-計画', '-設計']);
        expect(found.view.diff.removed.map((node) => [node.label, node.at.parent])).toEqual([['計画', null]]);
        expect(rectOf(found, -1).x).toBe(rectOf(found, 1).x);
        expect(rectOf(found, -1).y).toBeLessThan(rectOf(found, 1).y);
        const closed = arrange(before, after, [1]);
        expect([...closed.layout.layout.rects.keys()].sort((a, b) => a - b)).toEqual([-2, -1, 1]);
    });

    it('並んでいた最上位が 1 つになったら、消えた最上位は、残ったルートの前か後ろに並ぶ', () => {
        const found = arrange(`${HEAD}# 一\n\n- a\n\n# 二\n\n- b\n\n# 三\n\n- c\n`, `${HEAD}# 二\n\n- b\n`);
        const ghosts = new Map([...found.shown].map((id) => [nameOf(found, id), rectOf(found, id)]));
        expect([...ghosts.keys()].sort()).toEqual(['-a', '-c', '-一', '-三']);
        const root = rectOf(found, 1);
        expect(ghosts.get('-一')?.x).toBe(root.x);
        expect(ghosts.get('-三')?.x).toBe(root.x);
        expect(ghosts.get('-一')?.y).toBeLessThan(root.y);
        expect(ghosts.get('-三')?.y).toBeGreaterThan(root.y);
    });

    it.each([null, 'TB'] as const)('最上位に残像が並ぶ図でも (向き %s)、描かない根は外へ出ず、後のルートの下は、残像のない図と同じ形に並ぶ', (direction) => {
        const head = `---\nmarkdag: ${direction === null ? '{}' : `{ direction: ${direction} }`}\n---\n`;
        const body = '- 画面\n    - 部品\n    - 枠\n    - 色\n- 保存\n    - 形\n';
        const { layout, next } = arrange(`${head}# 計画\n\n## 設計\n\n${body}`, `${head}# 設計\n\n${body}`);
        const plain = layoutDocument(inputOf(next, []), next.model, directionOf(next.model));
        expect(layout.layout.graph).toEqual(plain.graph);
        expect(layout.layout.rects.has(0)).toBe(false);
        expect([...layout.ghostEdges, ...layout.layout.edges].some(({ edge }) => edge.source === 0 || edge.target === 0)).toBe(false);
        // 線の太さは深さで決まり、兄弟の間隔に入る。描かない根の分だけ深さがずれると、間隔が変わる
        const offsets = (rects: Map<number, Rect>): number[] => next.parsed.nodes.flatMap(({ id }) => [(rects.get(id)?.x ?? 0) - (rects.get(1)?.x ?? 0), (rects.get(id)?.y ?? 0) - (rects.get(1)?.y ?? 0)]);
        const want = offsets(plain.rects);
        offsets(layout.layout.rects).forEach((value, index) => expect(value).toBeCloseTo(want[index] as number, 9));
    });

    it('名前のないルート (並んだ最上位の親) は残像にしない。その子の残像は出る', () => {
        for (const [before, after] of [['- a\n- b\n', '- a\n'], ['- a\n- b\n', '# 計画\n\n- a\n'], ['# 一\n\n# 二\n', '# 二\n']] as const) {
            const view = prepareViewDiff(HEAD + before, HEAD + after);
            const next = renderDocument(HEAD + after, {});
            expect(view.diff.removed.some((node) => !node.counted)).toBe(true);
            const names = [...(planGhosts(view, next.parsed.nodes, next.model)?.ghosts.values() ?? [])].map(({ node }) => node.refText);
            expect(names).not.toContain('');
            expect(names.length).toBeGreaterThan(0);
        }
    });

    it('閉じた枝の中の残像は出ない。残像しか子のないノードは、閉じていても残像を隠さない', () => {
        const before = `${HEAD}# 計画\n\n- 設計\n    - 画面\n    - 保存\n- 実装\n    - 部品\n`;
        const after = `${HEAD}# 計画\n\n- 設計\n    - 画面\n- 実装\n`;
        expect(columns(arrange(before, after))).toEqual(['計画', '設計 実装', '-部品', '画面 -保存']);
        const closed = arrange(before, after, [2, 4]);
        expect(columns(closed)).toEqual(['計画', '設計 実装', '-部品']);
        expect(closed.layout.layout.graph.nodes.filter((node) => node.folded).map((node) => node.id)).toEqual([2]);
    });
});

describe('残像への関係の線', () => {
    const lines = (kind: string, list: string[]): string => `---\nmarkdag:\n    relations:\n        ${kind}:\n${list.map((line) => `            - ${line}\n`).join('')}---\n`;

    it.each(['chain', 'depends'])('%s の行き先だけを消したら、残像は先行のノードの右に並ぶ', (kind) => {
        const found = arrange(`${lines(kind, ['$a --> $b'])}# 計画\n\n- 設計 $a\n- 実装 $b\n`, `${HEAD}# 計画\n\n- 設計 $a\n`);
        expect(columns(found)).toEqual(['計画', '設計', '-実装']);
        expect(found.layout.ghostEdges.map(({ edge }) => [edge.kind, edge.source, edge.target])).toEqual([[kind, 2, -3]]);
        expect(found.layout.layoutParent.get(-3)).toBe(2);
    });

    it('先行のノードも一緒に消えたら、残像どうしが右へ並ぶ。前に抑えていた最上位からの線は、残像への線を渡したときだけ抑える', () => {
        const found = arrange(`${lines('chain', ['$a --> $b --> $c'])}# 計画\n\n- 設計 $a\n- 実装 $b\n- 公開 $c\n- 残る\n`, `${HEAD}# 計画\n\n- 残る\n`);
        expect(columns(found)).toEqual(['計画', '-設計 残る', '-実装', '-公開']);
    });

    it('1 行に複数の先行があっても、残像への線は集約点を作らない', () => {
        const found = arrange(`${lines('join', ['$a & $b --> $c'])}# 計画\n\n- 設計 $a\n- 実装 $b\n- 公開 $c\n`, `${HEAD}# 計画\n\n- 設計 $a\n- 実装 $b\n`);
        expect(found.layout.layout.aggregates).toEqual([]);
        expect(found.layout.ghostEdges.map(({ edge }) => [edge.kind, edge.source, edge.target])).toEqual([
            ['join', 2, -4],
            ['join', 3, -4],
        ]);
    });

    it('枝を閉じて残像が隠れたら、残ったノードの場所は、残像への線のない配置と一致する', () => {
        const relation = lines('chain', ['$a --> $b', '$c --> $d']);
        const before = `${relation}# 計画\n\n- 設計 $a\n- 実装 $c\n    - 部品 $b\n    - 画面\n- 公開 $d\n`;
        const after = `${lines('chain', ['$c --> $d'])}# 計画\n\n- 設計 $a\n- 実装 $c\n    - 画面\n- 公開 $d\n`;
        const closed = arrange(before, after, [3]);
        expect(closed.shown.size).toBe(0);
        const plain = layoutDocument(inputOf(closed.next, [3]), closed.next.model);
        expect(closed.layout.layout.rects).toEqual(plain.rects);
        expect(closed.layout.layout.edges).toEqual(plain.edges);
        expect(closed.layout.ghostEdges).toEqual([]);
        // 開けば出て、先行のノードからの線が入る
        expect(arrange(before, after).layout.ghostEdges.map(({ edge }) => [edge.kind, edge.source, edge.target])).toEqual([
            ['tree', 3, -4],
            ['chain', 2, -4],
        ]);
    });

    it('先行のノードが閉じた枝の中の残像なら、線はその枝のノードから出る', () => {
        const found = arrange(`${lines('chain', ['$a --> $b'])}# 計画\n\n- 設計 $p\n    - 画面 $a\n    - 保存\n- 公開 $b\n`, `${HEAD}# 計画\n\n- 設計 $p\n    - 保存\n`, [2]);
        expect(found.layout.ghostEdges.filter(({ edge }) => edge.kind === 'chain').map(({ edge }) => [edge.source, edge.target])).toEqual([[2, -5]]);
    });
});

describe('残像の入るグループ', () => {
    const HEADED = '---\nmarkdag:\n    groups:\n        g: { boundary: true }\n---\n# 計画\n\n';
    const groupsOf = (before: string, after: string): Record<string, string[]> => {
        const found = arrange(`${HEADED}${before}`, `${HEADED}${after}`);
        return Object.fromEntries([...(found.plan?.ghosts.keys() ?? [])].map((id) => [nameOf(found, id), found.plan?.groupsOf.get(id) ?? []]));
    };

    it('両隣が入っていれば入る。片側だけなら、前に入っていたときだけ入る', () => {
        expect(groupsOf('- a %g\n- x\n- b %g\n', '- a %g\n- b %g\n')).toEqual({ '-x': ['g'] });
        expect(groupsOf('- a %g\n- x %g\n- b\n', '- a %g\n- b\n')).toEqual({ '-x': ['g'] });
        expect(groupsOf('- a %g\n- x\n- b\n', '- a %g\n- b\n')).toEqual({ '-x': [] });
        expect(groupsOf('- a\n- x %g\n- b\n', '- a\n- b\n')).toEqual({ '-x': [] });
    });

    it('描くときの親が入っていれば、その下の残像も全部入る。続いた残像は、隣の本物まで見て決める', () => {
        expect(groupsOf('- a %g\n    - x\n        - y\n', '- a %g\n')).toEqual({ '-x': ['g'], '-y': ['g'] });
        expect(groupsOf('- a %g\n- x\n- y\n- b %g\n', '- a %g\n- b %g\n')).toEqual({ '-x': ['g'], '-y': ['g'] });
    });

    it('間の残像で、枠は 2 つに割れない', () => {
        const found = arrange(`${HEADED}- a %g\n- x\n- b %g\n`, `${HEADED}- a %g\n- b %g\n`);
        expect(found.layout.layout.frames.map(({ members }) => [...members].sort((a, b) => a - b))).toEqual([[-3, 2, 3]]);
    });
});
