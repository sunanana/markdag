// 道筋を、角を丸めた描く線にする。同じまとまりの線は、同じ角を同じ半径で丸める。計算だけで、DOM に触らない
import { boundsOf, type Rect } from '../../layout/layout';
import { roundedTogether, shifted, type Drawn, type Point } from './polyline';
import type { Route, Routes } from './routes';
import { changeAt } from './trunk-path';

export interface DrawnRoute {
    route: Route;
    drawn: Drawn;
    // ツリーの線の、親の色で描く長さ (線の始まりから)。ほかの線では 0
    until: number;
}

// どれも Routes と同じ番号とキーで引く
export interface DrawnRoutes {
    lines: Map<string, DrawnRoute>;
    ghosts: Map<string, DrawnRoute>;
    joins: Map<string, DrawnRoute>;
    extras: Map<string, DrawnRoute>;
    bundles: Map<number, DrawnRoute[]>;
}

const drawnTogether = (routes: readonly Route[]): DrawnRoute[] =>
    roundedTogether(routes.map(({ points }) => points)).flatMap((drawn, index) => {
        const route = routes[index];
        return route ? [{ route, drawn, until: route.split ? changeAt(drawn, route.split) : 0 }] : [];
    });

// 止まったときの形のままか、平行に動かすだけで済むまとまりの形。どちらでもなければ undefined
function reused(routes: readonly Route[], settled: DrawnRoute[] | undefined, shift: Point | undefined): DrawnRoute[] | undefined {
    if (!shift || settled?.length !== routes.length) return undefined;
    if (shift[0] === 0 && shift[1] === 0) return settled;
    return settled.flatMap(({ drawn, until }, index) => {
        const route = routes[index];
        return route ? [{ route, drawn: shifted(drawn, route.points, shift), until }] : [];
    });
}

// known は、同じ配置の、止まったときの形。形の変わらないまとまりを作り直さないために使う
export function drawRoutes({ lines, ghosts, joins, extras, bundles, shifts }: Routes, known?: DrawnRoutes): DrawnRoutes {
    const drawnOf = new Map<Route, DrawnRoute>();
    const drawnBundles = new Map<number, DrawnRoute[]>();
    for (const [bundle, routes] of bundles) {
        const members = reused(routes, known?.bundles.get(bundle), shifts?.get(bundle)) ?? drawnTogether(routes);
        for (const member of members) drawnOf.set(member.route, member);
        drawnBundles.set(bundle, members);
    }
    const drawnBy = (group: Map<string, Route>): Map<string, DrawnRoute> =>
        new Map([...group].flatMap(([key, route]) => {
            const drawn = drawnOf.get(route);
            return drawn ? [[key, drawn] as const] : [];
        }));
    return { lines: drawnBy(lines), ghosts: drawnBy(ghosts), joins: drawnBy(joins), extras: drawnBy(extras), bundles: drawnBundles };
}

// 描いた線ごとの、通る点を囲む矩形
export function boxesOf({ lines, ghosts, joins, extras }: DrawnRoutes): Rect[] {
    return [lines, ghosts, joins, extras].flatMap((group) => [...group.values()].map(({ drawn }) => drawn.box));
}

// 線の通る点を全部囲む矩形。線がなければ null
export function roomOf({ lines, ghosts, joins, extras }: Pick<Routes, 'lines' | 'ghosts' | 'joins' | 'extras'>, margin: number): Rect | null {
    const points = [lines, ghosts, joins, extras].flatMap((group) => [...group.values()].flatMap((route) => route.points));
    if (points.length === 0) return null;
    const { x, y, width, height } = boundsOf(points.map(([left, top]) => ({ x: left, y: top, width: 0, height: 0 })));
    return { x: x - margin, y: y - margin, width: width + margin * 2, height: height + margin * 2 };
}
