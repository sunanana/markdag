// 配置の計算が返した線の道筋を、描く線のキーで引ける形にする。合流に入る線は、集約点の前 (項目ごと) と後 (行き先ごとに 1 本) に分ける。
// 計算だけで、DOM に触らない
import type { PlacedAggregate, PlacedEdge } from '../../layout/layout';
import type { VisibleEdge } from '../../layout/project';
import type { Direction } from '../../model/model';
import type { Point } from './polyline';
import type { Split } from './trunk-path';

// ---- 道筋の計算の結果のうち、描く側が読む欄。番号は、結果の中の並びの番号 ----

export type Side = 'left' | 'right' | 'top' | 'bottom' | 'middle' | 'title';
// 枠は、グループの並びの番号と、メンバーのうちいちばん小さいノードの番号で指す
export type AnchorOn = { node: number } | { frame: { group: number; member: number } } | { join: number };
// 線の座標が、どの物のどの辺と一緒に動くか
export interface Anchor {
    on: AnchorOn;
    side: Side;
}
// 1 つの点の、x の分と y の分
export type PointAnchors = [Anchor | null, Anchor | null];

// edge、ghost、extra は、どれか 1 つだけが入る
export interface RoutedLine {
    edge?: number;
    ghost?: number;
    extra?: number;
    points: Point[];
    // 集約に入る線の、集約点が points の何番目か
    joinAt?: number;
    split?: Split;
    bundle: number;
    // 線分ごとの、動かないほうの座標の分
    anchors: Array<Anchor | null>;
    startAnchors: PointAnchors;
    endAnchors: PointAnchors;
}

export interface RoutedJoin {
    point: Point;
    xAnchor: Anchor | null;
    yAnchor: Anchor | null;
    linesIn: number[];
    linesOut: number[];
    aggregates: number[];
}

export interface LabelShift {
    group: number;
    member: number;
    // 枠の左の辺からラベルの左の端まで
    dx: number;
}

export interface LineRouting {
    lines: RoutedLine[];
    joins: RoutedJoin[];
    labelShifts: LabelShift[];
}

// ---- 描く線 ----

// 描く 1 本の線の道筋。points は角を丸める前で、始点から終わりの点 (合流に入る線は集約点) まで
export interface Route {
    key: string;
    // tree はツリーの線、into は合流の項目から集約点まで、out は集約点から行き先まで、relation はほかの relations の線
    role: 'tree' | 'relation' | 'into' | 'out';
    points: Point[];
    anchors: Array<Anchor | null>;
    startAnchors: PointAnchors;
    endAnchors: PointAnchors;
    split: Split | null;
    bundle: number;
}

// 集約点。inner は入る線の向き、outer は出る線の向き。into は入る線のキー、out は出る線 (集約) のキー
export interface Hub {
    point: Point;
    anchors: PointAnchors;
    inner: Direction;
    outer: Direction;
    into: string[];
    out: string[];
}

export interface Routes {
    // 図の線
    lines: Map<string, Route>;
    // 残像へ入る線
    ghosts: Map<string, Route>;
    // 集約点から行き先への線。集約のキーで引く
    joins: Map<string, Route>;
    // 道筋だけを求めた線 (差分の消えた線)
    extras: Map<string, Route>;
    // 線の anchors の join は、この並びの番号
    hubs: Hub[];
    // 重ねて描く線のまとまり。中は、図の線、残像へ入る線、集約点から出る線、消えた線の順
    bundles: Map<number, Route[]>;
    labelShifts: LabelShift[];
    // 動きの間、止まったときの形から平行に動いただけのまとまりと、そのずれ
    shifts?: ReadonlyMap<number, Point>;
}

// 描く線が 1 本もない
export const NO_ROUTES: Routes = { lines: new Map(), ghosts: new Map(), joins: new Map(), extras: new Map(), hubs: [], bundles: new Map(), labelShifts: [] };

export const lineKeyOf = ({ kind, source, target }: Pick<VisibleEdge, 'kind' | 'source' | 'target'>): string => `${kind}:${source}>${target}`;

const onHub = (join: number): PointAnchors => [
    { on: { join }, side: 'middle' },
    { on: { join }, side: 'middle' },
];

// まとまりごとの線の一覧を付ける
function bundled(routes: Omit<Routes, 'bundles'>): Routes {
    const bundles = new Map<number, Route[]>();
    for (const route of [routes.lines, routes.ghosts, routes.joins, routes.extras].flatMap((group) => [...group.values()])) {
        const bundle = bundles.get(route.bundle);
        if (bundle) bundle.push(route);
        else bundles.set(route.bundle, [route]);
    }
    return { ...routes, bundles };
}

// 全部の線を 1 本ずつ作り直す
export function mapRoutes(routes: Routes, change: (route: Route) => Route): Routes {
    const changed = (group: Map<string, Route>): Map<string, Route> => new Map([...group].map(([key, route]) => [key, change(route)]));
    return bundled({ ...routes, lines: changed(routes.lines), ghosts: changed(routes.ghosts), joins: changed(routes.joins), extras: changed(routes.extras) });
}

// 道筋の計算の結果の番号が指す並び。edges と aggregates は配置の結果、ghostEdges は残像へ入る線、extraLines は道筋だけを求めるために渡した線
export interface LineSources {
    // 描かない線は undefined にする
    edges: ReadonlyArray<PlacedEdge | undefined>;
    // 道筋の計算が集めた線に、当てはまる集約がなければ、集めずに 1 本ずつ行き先まで描く
    aggregates: readonly PlacedAggregate[];
    ghostEdges?: readonly PlacedEdge[];
    extraLines?: ReadonlyArray<{ key: string } | undefined>;
}

export function drawnRoutesOf(routing: LineRouting, { edges, aggregates, ghostEdges = [], extraLines = [] }: LineSources): Routes {
    const [lines, ghosts, joins, extras] = [new Map<string, Route>(), new Map<string, Route>(), new Map<string, Route>(), new Map<string, Route>()];
    const isKnown = (numbers: readonly number[]): boolean => numbers.some((number) => aggregates[number] !== undefined);
    const joinOf = new Map(routing.joins.flatMap(({ linesIn, aggregates: numbers }, join) => (isKnown(numbers) ? linesIn : []).map((line): [number, number] => [line, join])));
    const placeOf = ({ edge, ghost, extra }: RoutedLine): { key?: string; edge?: VisibleEdge; group: Map<string, Route> } => {
        const placed = edge !== undefined ? edges[edge] : ghost !== undefined ? ghostEdges[ghost] : undefined;
        if (placed) return { key: lineKeyOf(placed.edge), edge: placed.edge, group: ghost === undefined ? lines : ghosts };
        return { key: extra === undefined ? undefined : extraLines[extra]?.key, group: extras };
    };

    routing.lines.forEach((line, index) => {
        const { key, edge, group } = placeOf(line);
        if (key === undefined) return;
        const { points, anchors, startAnchors, endAnchors, joinAt, split = null, bundle } = line;
        const join = joinOf.get(index);
        group.set(
            key,
            join === undefined || joinAt === undefined
                ? { key, role: edge?.kind === 'tree' ? 'tree' : 'relation', points, anchors, startAnchors, endAnchors, split, bundle }
                : { key, role: 'into', points: points.slice(0, joinAt + 1), anchors: anchors.slice(0, joinAt), startAnchors, endAnchors: onHub(join), split: null, bundle },
        );
    });

    const hubs = routing.joins.map(({ point, xAnchor, yAnchor, linesIn, linesOut, aggregates: numbers }, index): Hub => {
        const own = numbers.flatMap((number) => aggregates[number] ?? []);
        const members = [...linesOut, ...linesIn].flatMap((number) => routing.lines[number] ?? []);
        for (const { key, target } of own) {
            const line = members.find((member) => member.joinAt !== undefined && placeOf(member).edge?.target === target);
            if (line?.joinAt === undefined) continue;
            const { points, anchors, endAnchors, joinAt, bundle } = line;
            joins.set(key, { key, role: 'out', points: points.slice(joinAt), anchors: anchors.slice(joinAt), startAnchors: onHub(index), endAnchors, split: null, bundle });
        }
        return {
            point,
            anchors: [xAnchor, yAnchor],
            inner: own[0]?.inner ?? 'LR',
            outer: own[0]?.outer ?? 'LR',
            into: linesIn.flatMap((number) => routing.lines[number] ?? []).flatMap((line) => placeOf(line).key ?? []),
            out: own.flatMap(({ key }) => (joins.has(key) ? [key] : [])),
        };
    });
    return bundled({ lines, ghosts, joins, extras, hubs, labelShifts: routing.labelShifts });
}
