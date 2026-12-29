// 重なっている線のうち、どれがそこを描くかを、線の見た目 (差分の印、選択、濃さ、太さ) から決める。薄くした線が何本重なっても濃くならず、
// 選んだ線は始点まで途切れない。計算だけで、DOM に触らない
import type { DrawnRoute } from './drawn';
import { CORNER, type Range } from './polyline';
import { dashOf, firstRanges, sharesOf, touching, type Strand } from './shares';

export interface LineLook {
    line: DrawnRoute;
    opacity: number;
    width: number;
    isSelected: boolean;
    // 差分の印があって、ぼかさずに残す線
    isMarked: boolean;
    // 1 本だけ見た目を変えてあり、始点から行き先までの全部をこの線が描く。ほかの線は、重なる所を描かない
    isWhole: boolean;
    // 透明にして、上に別の線を描いている線。ほかの線の場所を取らない
    isAside: boolean;
    // 見えている縁取りがある線
    hasCasing: boolean;
    // 矢じりの見た目。矢じりのない線では null
    arrow: string | null;
}

// 描く順の 1 つ。trunk は、ツリーの線の親の色の側
export interface PaintedPart {
    look: LineLook;
    part: 'line' | 'trunk';
}

export interface LinePaint {
    // 線の stroke-dasharray。null は付けない (全部を描く)
    dashes: string | null;
    // ツリーの線の、親の色の側で描く所
    trunk: Range[];
    // 縁取りの stroke-dasharray
    casingDashes: string | null;
    showsArrow: boolean;
}

// ほかの線と分かれるか合わさる所から、縁取りを付けない長さ。角の弧の縁取りが、もとの線の縁を削らないようにする
const JOINT = CORNER * 2;

// ほかの線に触れているだけとみなす長さ (px)。集約点では、上と下から来た線が点で触れる。長さの計算の誤差や、
// 動きの間の丸めで、触れた所が短い重なりに見えても、縁取りを離さない
const TOUCH = 0.05;

const partKey = (key: string, part: PaintedPart['part']): string => `${part}|${key}`;

// 全部を描く線、印、選択、濃さ、太さの順に比べた値。濃さは 0 から 1 で、太さは 10 に届かない
const rankOf = ({ isWhole, isMarked, isSelected, opacity, width }: LineLook): number => (isWhole ? 1e7 : 0) + (isMarked ? 1e6 : 0) + (isSelected ? 1e5 : 0) + opacity * 1e4 + width;

// ツリーの線の、親の色の側と子の色の側が描く所
const withinOf = ({ look: { isWhole, line: { drawn, until } }, part }: PaintedPart): Range => (part === 'trunk' ? [0, isWhole ? 0 : until] : [isWhole ? 0 : until, drawn.length]);

const strandOf = (painted: PaintedPart): Strand => ({ key: partKey(painted.look.line.route.key, painted.part), drawn: painted.look.line.drawn, rank: rankOf(painted.look), within: withinOf(painted) });

// 縁取りを、ほかの線と重なる所から離す
const awayFromJoints = (ranges: readonly Range[], length: number): Range[] =>
    ranges.flatMap(([low, high]) => {
        const range: Range = [low > TOUCH ? low + JOINT : 0, high < length - TOUCH ? high - JOINT : length];
        return range[1] > range[0] ? [range] : [];
    });

// どの線も濃さが同じ図での、線の stroke-dasharray。重なったまま、自分の色の側の全部を描く
export const plainDashes = ({ drawn, until }: Pick<DrawnRoute, 'drawn' | 'until'>): string | null => dashOf({ ranges: drawn.length > until ? [[until, drawn.length]] : [] }, drawn);

// 縁取りの stroke-dasharray を線のキーごとに。縁取りは、幹とツリーの線が通る所には付けず、残りは先に描く線のものにする
// (あとの線の縁取りが、先の線を消さない)。ツリーの線がそこを描いていなくても付けない。付けると、すぐ先で分かれるツリーの線の角が欠ける
export function casingDashes(parts: readonly PaintedPart[]): Map<string, string | null> {
    const cased = parts.flatMap(({ look, part }) => (part === 'line' && look.hasCasing ? [look.line] : []));
    if (cased.length === 0) return new Map();
    const trees = parts.filter(({ look, part }) => part === 'trunk' || look.line.route.role === 'tree');
    const ranges = firstRanges(cased, trees.map((tree) => ({ drawn: tree.look.line.drawn, within: withinOf(tree) })));
    return new Map(cased.map(({ route, drawn }, index) => [route.key, dashOf({ ranges: awayFromJoints(ranges[index] ?? [], drawn.length) }, drawn)]));
}

// 同じ所へ同じ向きに着く、同じ見た目の矢じり
function arrowPlaceOf({ arrow, line: { route: { points } } }: LineLook): string | null {
    const [before, end] = [points.at(-2), points.at(-1)];
    if (arrow === null || !before || !end) return null;
    return [arrow, ...end, Math.sign(end[0] - before[0]), Math.sign(end[1] - before[1])].join('|');
}

// parts は描く順。isShaded が false (どの線も濃さが同じ図) なら、線は重なったまま全部を描く。縁取りはどちらでも、1 か所に 1 本だけにする
export function linePaints(parts: readonly PaintedPart[], isShaded: boolean): Map<string, LinePaint> {
    const shares = isShaded ? sharesOf(parts.filter(({ look }) => !look.isAside).map(strandOf)) : null;
    const rangesOf = (painted: PaintedPart): Range[] => {
        const owned = shares?.get(partKey(painted.look.line.route.key, painted.part))?.ranges;
        if (owned) return owned;
        const [low, high] = withinOf(painted);
        return high > low ? [[low, high]] : [];
    };

    const lines = parts.filter(({ part }) => part === 'line');
    const casings = casingDashes(parts);

    const arrows = new Map<string, LineLook>();
    for (const { look } of isShaded ? lines : []) {
        const place = look.isAside ? null : arrowPlaceOf(look);
        const known = place === null ? undefined : arrows.get(place);
        if (place !== null && (!known || rankOf(look) >= rankOf(known))) arrows.set(place, look);
    }
    const shownArrows = new Set(arrows.values());

    const trunks = new Map(parts.filter(({ part }) => part === 'trunk').map((part) => [part.look, rangesOf(part)]));
    return new Map(
        lines.map((part) => {
            const { look } = part;
            const { route, drawn } = look.line;
            return [
                route.key,
                {
                    dashes: dashOf({ ranges: rangesOf(part) }, drawn),
                    trunk: trunks.get(look) ?? [],
                    casingDashes: look.hasCasing ? (casings.get(route.key) ?? null) : dashOf({ ranges: [] }, drawn),
                    showsArrow: !isShaded || look.isAside || look.arrow === null || shownArrows.has(look),
                },
            ];
        }),
    );
}

const LOOK_FIELDS = ['opacity', 'width', 'isSelected', 'isMarked', 'isWhole', 'isAside', 'hasCasing', 'arrow'] as const satisfies ReadonlyArray<keyof LineLook>;

// 線の形と描く順がそのままで、見た目だけが変わった図の塗り方。known は変わる前の塗り方で、before はそのときの見た目。
// 変わった線と、同じ所を通る線だけを決め直して返す。決めるのに要るのは、さらにその線と同じ所を通る線まで
export function repaints(parts: readonly PaintedPart[], isShaded: boolean, before: ReadonlyMap<string, LineLook>): Map<string, LinePaint> {
    const looks = new Map(parts.map(({ look }) => [look.line.route.key, look]));
    const strands = [...looks].map(([key, { line: { drawn } }]) => ({ key, drawn }));
    const isChanged = (key: string): boolean => LOOK_FIELDS.some((field) => looks.get(key)?.[field] !== before.get(key)?.[field]);
    const changed = strands.filter(({ key }) => isChanged(key));
    if (changed.length === 0) return new Map();
    const affected = touching(strands, changed);
    const around = touching(strands, strands.filter(({ key }) => affected.has(key)));
    const paints = linePaints(parts.filter(({ look }) => around.has(look.line.route.key)), isShaded);
    return new Map([...paints].filter(([key]) => affected.has(key)));
}

// 集約点が同じ所に重なるときに、見せる丸を 1 つずつ選ぶ。points は描く順
export function shownPoints(points: ReadonlyArray<{ key: string; place: string; isAdded: boolean; isSelected: boolean; opacity: number }>): Set<string> {
    const shown = new Map<string, (typeof points)[number]>();
    const rank = ({ isAdded, isSelected, opacity }: (typeof points)[number]): number => (isAdded ? 0 : 100) + (isSelected ? 10 : 0) + opacity;
    for (const point of points) {
        const known = shown.get(point.place);
        if (!known || rank(point) >= rank(known)) shown.set(point.place, point);
    }
    return new Set([...shown.values()].map(({ key }) => key));
}
