// 残像 (消えたノードと、動いたノードの元の場所) を、後のドキュメントの配置に入れる。DOM に触らない。
// 残像の番号は、前の番号を負にしたもの。後のノードの番号は正なので、符号だけで見分けられる。
// 配置の計算は、番号の小さい順をドキュメントの順とみなすので、差し込んだあとの木を深さ優先でたどって 1 から振り直して渡し、結果を元の番号に戻す。
// 外へ渡す欄 (graph、edges、集約) は後のドキュメントの分だけにし、残像へ入る線は別に返す
import type { NodeRef, NodeSide, VisibleDiff } from '../../diff/diff';
import type { LayoutInput, LayoutInputRelation } from '../../layout/input-types';
import {
    boundsOf,
    layoutDocument,
    type DocumentLayout,
    type ExtraLine,
    type FramePlace,
    type Measured,
    type PlacedEdge,
    type RouteAnchor,
    type RoutedLine,
    type Routing,
} from '../../layout/layout';
import type { VisibleEdge } from '../../layout/project';
import type { Direction, GraphModel } from '../../model/model';
import type { OutlineNode } from '../../parse/document';
import type { ViewDiff } from './prepare';

export interface Ghost {
    id: number;
    // moved は動いたノードの元の場所。そのノードだけで、配下は付かない
    kind: 'removed' | 'moved';
    // 動いたノードの、後の番号
    nextId: number | null;
    // 前のドキュメントのノードと、その所属
    node: OutlineNode;
    groups: readonly string[];
    // 描くときの親。最上位なら null
    parent: number | null;
}

// 開閉によらない、残像の並びと、配置に足す値。ドキュメントが替わるまで使い回せる
export interface GhostPlan {
    // ドキュメントの順
    ghosts: ReadonlyMap<number, Ghost>;
    // 残像を差し込んだ木。深さ優先の順。後のルートと同じ階層に残像が並ぶときは、描かない根が先頭に入る
    order: ReadonlyArray<{ id: number; parent: number | null }>;
    hasHiddenRoot: boolean;
    // 残像を入れるグループ (枠か向きを持つグループだけ)。木の上の兄弟を隣とみなしたもの
    groupsOf: ReadonlyMap<number, string[]>;
    // 前のドキュメントで、残像のノードへ入っていた線
    relations: readonly LayoutInputRelation[];
    // 前のドキュメントで、ルートからの線を出していなかった残像
    suppressRootLine: readonly number[];
}

export interface GhostLayout {
    // graph、edges、aggregates は後のドキュメントの分だけ。rects、gaps、plannedX、nodeSize、nodeDirections、
    // 枠の members と、routing は、残像の番号も含む
    layout: DocumentLayout;
    // 残像へ入る線 (木の線と、関係の線)
    ghostEdges: PlacedEdge[];
    // 残像も入れた、配置上の親
    layoutParent: Map<number, number>;
}

// 描かない根。後のノードの番号とも残像の番号とも重ならない
const HIDDEN_ROOT = 0;

export const idOf = ({ side, id }: NodeSide): number => (side === 'next' ? id : -id);
const spotOf = (parent: number | null, after: number | null): string => `${parent}|${after}`;

// 残像がなければ null
export function planGhosts({ diff, base }: ViewDiff, nodes: readonly OutlineNode[], model: Pick<GraphModel, 'groups' | 'groupsOf'>): GhostPlan | null {
    const ghosts = new Map<number, Ghost>();
    // 親と直前の兄弟の組ごとの残像。同じ場所の残像は 1 つだけで、続く残像は前の残像を直前の兄弟に持つ
    const spots = new Map<string, number>();
    const refId = (ref: NodeRef | null): number | null => (ref === null ? null : idOf(ref));
    const put = (baseId: number, kind: Ghost['kind'], nextId: number | null, place: { parent: NodeRef | null; after: NodeRef | null }): void => {
        const node = base.parsed.nodes[baseId - 1];
        if (!node) return;
        ghosts.set(-baseId, { id: -baseId, kind, nextId, node, groups: base.model.groupsOf.get(baseId) ?? [], parent: refId(place.parent) });
        spots.set(spotOf(refId(place.parent), refId(place.after)), -baseId);
    };
    // 名前のないルートは、描くものがないので残像にしない
    for (const node of diff.removed) if (node.counted) put(node.baseId, 'removed', null, node.at);
    for (const node of diff.nodes) if (node.move && node.baseId !== null) put(node.baseId, 'moved', node.id, node.move.from);
    if (ghosts.size === 0) return null;

    const realChildren = new Map<number | null, number[]>();
    for (const { id, parent } of nodes) {
        const list = realChildren.get(parent);
        if (list) list.push(id);
        else realChildren.set(parent, [id]);
    }
    // 残像も入れた子の並び
    const familyOf = (parent: number | null): number[] => {
        const family: number[] = [];
        let after: number | null = null;
        const addGhosts = (): void => {
            for (let ghost = spots.get(spotOf(parent, after)); ghost !== undefined; ghost = spots.get(spotOf(parent, after))) {
                family.push(ghost);
                after = ghost;
            }
        };
        addGhosts();
        for (const id of realChildren.get(parent) ?? []) {
            family.push(id);
            after = id;
            addGhosts();
        }
        return family;
    };

    const top = familyOf(null);
    const hasHiddenRoot = top.length > 1;
    const order: Array<{ id: number; parent: number | null }> = hasHiddenRoot ? [{ id: HIDDEN_ROOT, parent: null }] : [];
    const placed = new Map<number, Ghost>();
    const families = new Map<number, number[]>();
    const rest = top.map((id) => ({ id, parent: hasHiddenRoot ? HIDDEN_ROOT : null, family: top })).reverse();
    for (let item = rest.pop(); item !== undefined; item = rest.pop()) {
        const { id, parent, family } = item;
        order.push({ id, parent });
        const ghost = ghosts.get(id);
        if (ghost) {
            placed.set(id, ghost);
            families.set(id, family);
        }
        const children = familyOf(id);
        for (const child of [...children].reverse()) rest.push({ id: child, parent: id, family: children });
    }
    const groupsOf = groupGhosts(placed.values(), (id) => families.get(id), model);

    const nextIds = new Map(diff.matches);
    const relations = base.model.relations.flatMap(({ kind, source, target }, index): LayoutInputRelation[] => {
        if (!placed.has(-target)) return [];
        return [{ kind, source: nextIds.get(source) ?? -source, target: -target, origin: `diff-ghost:${index}` }];
    });
    const suppressRootLine = base.model.suppressRootLine.map((id) => -id).filter((id) => placed.has(id));
    return { ghosts: placed, order, hasHiddenRoot, groupsOf, relations, suppressRootLine };
}

// 残像を入れるグループ。枠は隣り合う兄弟がつながって 1 つになるので、間の残像がグループの外にあると枠が 2 つに割れる。
// familyOf は残像を含む兄弟の並び。ghosts はドキュメントの順 (親の残像が先)
function groupGhosts(ghosts: Iterable<Ghost>, familyOf: (id: number) => readonly number[] | undefined, model: Pick<GraphModel, 'groups' | 'groupsOf'>): Map<number, string[]> {
    const wanted = model.groups.filter((group) => group.boundary || group.direction !== undefined).map((group) => group.id);
    const found = new Map<number, string[]>();
    const isIn = (id: number | null | undefined, group: string): boolean => id !== null && id !== undefined && ((id > 0 ? model.groupsOf : found).get(id)?.includes(group) ?? false);
    for (const { id, parent, groups: before } of ghosts) {
        const family = familyOf(id) ?? [];
        const at = family.indexOf(id);
        const above = family.slice(0, at).filter((other) => other > 0).at(-1);
        const below = family.slice(at + 1).find((other) => other > 0);
        found.set(
            id,
            wanted.filter((group) => {
                const [inAbove, inBelow] = [isIn(above, group), isIn(below, group)];
                return isIn(parent, group) || (inAbove && inBelow) || (before.includes(group) && (inAbove || inBelow));
            }),
        );
    }
    return found;
}

// 一部の残像を、初めからないものにした並び。場所を空けず、線の端にもならない
export function planWithout(plan: GhostPlan, dropped: ReadonlySet<number>): GhostPlan {
    if (dropped.size === 0) return plan;
    const isKept = (id: number): boolean => !dropped.has(id);
    return {
        ghosts: new Map([...plan.ghosts].filter(([id]) => isKept(id))),
        order: plan.order.filter(({ id }) => isKept(id)),
        hasHiddenRoot: plan.hasHiddenRoot,
        groupsOf: new Map([...plan.groupsOf].filter(([id]) => isKept(id))),
        relations: plan.relations.filter(({ source, target }) => isKept(source) && isKept(target)),
        suppressRootLine: plan.suppressRootLine.filter(isKept),
    };
}

// 今の開閉で図に出ている残像
export function shownGhosts(plan: GhostPlan, { removed, movedFrom }: Pick<VisibleDiff, 'removed' | 'movedFrom'>): Set<number> {
    return new Set([...removed, ...movedFrom].map((baseId) => -baseId).filter((id) => plan.ghosts.has(id)));
}

// 残像を入れて配置する。input は後のドキュメントの入力で、folded は、後のドキュメントに子のあるノードだけにして渡す
// (残像しか子のないノードを閉じていることにすると、残像の見えている・いないが visibleDiff とずれる)。
// measured と extraLines のノードの番号は、残像なら負の番号で渡す
export function layoutWithGhosts(
    input: LayoutInput,
    model: Pick<GraphModel, 'groups' | 'groupsOf'>,
    options: { direction?: Direction; measured?: Measured; extraLines?: readonly ExtraLine[] },
    plan: GhostPlan,
    { shown, sizeOf }: { shown: ReadonlySet<number>; sizeOf: (ghost: Ghost) => [number, number] },
): GhostLayout {
    const { order, ghosts, hasHiddenRoot } = plan;
    const positions = new Map(order.map(({ id }, index) => [id, index + 1]));
    const at = (id: number): number => positions.get(id) as number;
    const nodes = new Map(input.nodes.map((node) => [node.id, node]));
    // 隠れた残像への線を渡すと、端が閉じたノードに読み替わって普通の線と 1 本にまとまり、残ったノードの場所が変わる
    const relations = plan.relations.filter(({ target }) => shown.has(target));
    const composed: LayoutInput = {
        name: input.name,
        nodes: order.map(({ id }) => {
            const node = nodes.get(id);
            if (node) return { ...node, id: at(id) };
            const ghost = ghosts.get(id);
            const [width, height] = ghost && shown.has(id) ? sizeOf(ghost) : [0, 0];
            return { id: at(id), label: ghost?.node.refText ?? '', width, height, groups: [] };
        }),
        treeEdges: order.flatMap(({ id, parent }) => (parent === null ? [] : [{ source: at(parent), target: at(id) }])),
        relations: [...input.relations, ...relations].map((relation) => ({ ...relation, source: at(relation.source), target: at(relation.target) })),
        // 図に出ている残像には、前に入っていた線を必ず渡している。線を渡さないのは隠れた残像だけなので、選り分けずに入れてよい
        suppressRootLine: [...input.suppressRootLine, ...plan.suppressRootLine].map(at),
        folded: input.folded.map(at),
    };
    const ids = order.map(({ id }) => id);
    const { measured, extraLines } = options;
    const titles = [...(measured?.titles ?? [])].flatMap(([id, title]) => (positions.has(id) ? [[at(id), title] as const] : []));
    const routingInput = {
        ...(measured ? { measured: { ...measured, titles: new Map(titles) } } : {}),
        ...(extraLines ? { extraLines: extraLines.map((line) => ({ ...line, source: at(line.source), target: at(line.target) })) } : {}),
    };
    const layOut = (groupsOf: ReadonlyMap<number, string[]>): GhostLayout => {
        const placedModel = { groups: model.groups, groupsOf: new Map([...model.groupsOf, ...groupsOf].map(([id, groups]) => [at(id), groups])) };
        return restoreIds(layoutDocument(composed, placedModel, { ...options, ...routingInput, ...(hasHiddenRoot ? { hasHiddenRoot } : {}) }), ids, hasHiddenRoot);
    };
    const first = layOut(plan.groupsOf);
    // 関係の線で別の列へ動いたノードがあると、実際に並ぶ隣は木の上の隣と違う。グループが変わるときだけ、実際の並びで決め直して配置する
    const settled = new Map([...plan.groupsOf, ...groupGhosts([...ghosts.values()].filter(({ id }) => shown.has(id)), columnsOf(first, order), model)]);
    return [...settled].every(([id, groups]) => groups.join('\n') === plan.groupsOf.get(id)?.join('\n')) ? first : layOut(settled);
}

// 配置のあとの、同じ列に並ぶ兄弟 (配置上の親が同じもの)。並びは配置の計算と同じで、ドキュメントの順
function columnsOf({ layout, layoutParent }: GhostLayout, order: GhostPlan['order']): (id: number) => number[] | undefined {
    const columns = new Map<number, number[]>();
    for (const { id } of order) {
        if (!layout.rects.has(id)) continue;
        const parent = layoutParent.get(id) ?? HIDDEN_ROOT;
        const column = columns.get(parent);
        if (column) column.push(id);
        else columns.set(parent, [id]);
    }
    return (id) => columns.get(layoutParent.get(id) ?? HIDDEN_ROOT);
}

// 線の道筋の、番号の入る欄を全部、元の番号に戻す。own は振り直した番号から元の番号を引く。
// lineOf は振り直した図の線の添字から、分けたあとの置き場を引く (描かない根から出る線は null)。そういう線は除き、lines の添字を詰める。
// groups、aggregates、extraLines の添字と、まとまりの番号は、振り直していないのでそのまま
export function restoreRouting(routing: Routing, own: (id: number) => number, lineOf: (edge: number) => Pick<RoutedLine, 'edge' | 'ghost'> | null): Routing {
    const placeOf = <T extends FramePlace>(place: T): T => ({ ...place, member: own(place.member) });
    const anchorOf = (anchor: RouteAnchor | null): RouteAnchor | null => {
        if (anchor === null) return null;
        const { on } = anchor;
        if ('node' in on) return { ...anchor, on: { node: own(on.node) } };
        return 'frame' in on ? { ...anchor, on: { frame: placeOf(on.frame) } } : anchor;
    };
    const endOf = ([x, y]: RoutedLine['startAnchors']): RoutedLine['startAnchors'] => [anchorOf(x), anchorOf(y)];

    const lines: RoutedLine[] = [];
    const lineAt = routing.lines.map(({ edge, ...line }) => {
        const place = edge === undefined ? {} : lineOf(edge);
        if (place === null) return null;
        return lines.push({ ...line, ...place, anchors: line.anchors.map(anchorOf), startAnchors: endOf(line.startAnchors), endAnchors: endOf(line.endAnchors) }) - 1;
    });
    const linesOf = (indexes: number[]): number[] => indexes.flatMap((index) => lineAt[index] ?? []);
    return {
        ...routing,
        lines,
        joins: routing.joins.map((join) => ({ ...join, xAnchor: anchorOf(join.xAnchor), yAnchor: anchorOf(join.yAnchor), linesIn: linesOf(join.linesIn), linesOut: linesOf(join.linesOut) })),
        frameEntries: routing.frameEntries.map((entry) => ({ ...placeOf(entry), parent: own(entry.parent), roots: entry.roots.map(own) })).filter(({ parent }) => parent !== HIDDEN_ROOT),
        labelShifts: routing.labelShifts.map(placeOf),
    };
}

// 配置の結果の、番号の入る欄を全部、元の番号に戻す。ids は振り直した番号の順の、元の番号
function restoreIds(result: DocumentLayout, ids: number[], hasHiddenRoot: boolean): GhostLayout {
    const own = (id: number): number => ids[id - 1] as number;
    const byNode = <T>(values: Map<number, T>): Map<number, T> => new Map([...values].map(([id, value]): [number, T] => [own(id), value]).filter(([id]) => id !== HIDDEN_ROOT));
    const edgeOf = (edge: VisibleEdge): VisibleEdge => ({ ...edge, source: own(edge.source), target: own(edge.target) });

    const edges: PlacedEdge[] = [];
    const ghostEdges: PlacedEdge[] = [];
    // 元の添字ごとの、分けたあとの置き場と添字。描かない根から出る線は、どちらにも入れない
    const moved = result.edges.map((placed) => {
        const edge = edgeOf(placed.edge);
        if (edge.source === HIDDEN_ROOT) return null;
        const list = edge.target > 0 ? edges : ghostEdges;
        return { list, index: list.push({ ...placed, edge }) - 1 };
    });

    const rects = byNode(result.rects);
    const layoutParent = new Map([...byNode(result.graph.layoutParent)].map(([child, parent]): [number, number] => [child, own(parent)]).filter(([, parent]) => parent !== HIDDEN_ROOT));
    const layout: DocumentLayout = {
        ...result,
        graph: {
            rootId: 1,
            nodes: result.graph.nodes.flatMap((node) => {
                const id = own(node.id);
                if (id <= 0) return [];
                const parent = node.treeParent === null ? HIDDEN_ROOT : own(node.treeParent);
                return [{ ...node, id, depth: hasHiddenRoot ? node.depth - 1 : node.depth, treeParent: parent === HIDDEN_ROOT ? null : parent }];
            }),
            edges: result.graph.edges.map(edgeOf).filter(({ source, target }) => source !== HIDDEN_ROOT && target > 0),
            layoutParent: new Map([...layoutParent].filter(([child]) => child > 0)),
        },
        frames: result.frames.map((frame) => ({ ...frame, members: frame.members.map(own) })),
        rects,
        gaps: byNode(result.gaps),
        plannedX: byNode(result.plannedX),
        nodeSize: byNode(result.nodeSize),
        nodeDirections: byNode(result.nodeDirections),
        edges,
        bounds: hasHiddenRoot ? boundsOf([...rects.values()]) : result.bounds,
        aggregates: result.aggregates.map((aggregate) => ({
            ...aggregate,
            // キーの終わりは「>行き先の番号」
            key: `${aggregate.key.slice(0, aggregate.key.lastIndexOf('>') + 1)}${own(aggregate.target)}`,
            target: own(aggregate.target),
            sources: aggregate.sources.map(own),
            commonParent: own(aggregate.commonParent),
            edges: aggregate.edges.flatMap((index) => moved[index]?.index ?? []),
        })),
        routing: restoreRouting(result.routing, own, (edge) => {
            const to = moved[edge];
            if (!to) return null;
            return to.list === edges ? { edge: to.index } : { ghost: to.index };
        }),
    };
    return { layout, ghostEdges, layoutParent };
}
