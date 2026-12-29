// 直角の折れ線を見る e2e が一緒に使う部品: 図を開いて描く、描いた要素から線・ノード・枠を読む、線の決まりを破る所を数える。
// 線は描いた path の d から読む (道筋の計算の結果は使わない)。長さはどれも図の座標の px。
// 決まりの数は要件 (直角の線の仕様) のもので、描いた図から写した数はない。
// 公開の入口 (dist/markdag.iife.js) だけを呼ぶ。先に npm run build
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { installInkBounds, type InkWindow } from './ink-bounds';

const IIFE = resolve('dist/markdag.iife.js');

export type Point = [number, number];
export type Direction = 'LR' | 'TB';
export type Side = '左' | '右' | '上' | '下';

export interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
export type Labeled = Box & { label: string };

export interface Line {
    key: string;
    // 線の種類 (data-key の : の前。tree、chain、depends、join、aggregate など)
    kind: string;
    // 「元 → 行き先」(ノードの 1 行目の文字)。集約に入る線は「元 → 集約点」、集約点から出る 1 本は「集約点 → 行き先」
    name: string;
    source: string;
    target: string;
    // 始点と、いちばん先の行き先のノードの番号。集約点から出る 1 本の始点は null
    sourceId: number | null;
    targetId: number;
    // 進む向き。集約点から出る 1 本は、集約点より先の向き
    direction: Direction;
    hasArrow: boolean;
    d: string;
    // 角を丸める前の折れ線の点 (始点、角、終点)
    points: Point[];
}

export interface NodeBox extends Labeled {
    id: number;
    parent: number | null;
}

export interface Fold {
    id: number;
    label: string;
    x: number;
    y: number;
    // 半径 + 線の太さの半分
    reach: number;
}

export interface Badge {
    key: string;
    text: string;
    // 文字を置いた点 (text の x と y) と、文字の描かれた矩形
    at: Point;
    box: Box;
}

export interface Drawing {
    lines: Line[];
    // 配置に渡った線のうち、描いた path のないもの
    missing: string[];
    nodes: NodeBox[];
    // ノードの文字の行の矩形
    texts: Labeled[];
    frames: Labeled[];
    frameLabels: Labeled[];
    folds: Fold[];
    // 集約点の丸の中心
    joints: Point[];
    badges: Badge[];
}

// 要件の数
export const LINE_RULES = {
    cornerRadius: 6,
    // ノードの上から、矢印の入る高さ (題の 1 行目の真ん中) まで
    titleMiddle: 10,
    // 矢印の手前の段をなくすために、入る高さをずらしてよい幅。ツリーの線も入る行き先と、入らない行き先
    titleShift: { withTree: 7, alone: 12 },
    // ツリーの線と矢印の両方が上から入るときの、ツリーの線のずれ
    treeShift: 12,
    // 矢印の線の終わりと、上か下から入るノードの辺の間
    arrowGap: 4,
    arrowRun: 13,
    nodeRoom: { side: 5, top: 1, bottom: 6 },
    // 分かれ目の線から子まで。向きを書いた、親を含まない枠の中の TB では 20
    split: { child: 12, frameChildTb: 20, frameEdge: 20 },
    // 出口からこの長さまでは枝分かれしない
    leave: 12,
    frameSide: { distance: 13.5, length: 12 },
    closeLines: { distance: 8, length: 60 },
    // 行の間で詰めてよい線どうしの間
    tightest: 3,
};

// 丸めた数で描くので、長さの比べに許す差
const EPS = 0.05;
const TOL = 0.5;

// ---- 描く ----

// style は、頁に足す CSS
export async function openDiagram(page: Page, { width = 1800, height = 1400, style = '' } = {}): Promise<void> {
    if (!existsSync(IIFE)) throw new Error('dist/markdag.iife.js がない (npm run build を先に実行する)');
    await page.setViewportSize({ width, height });
    await page.setContent(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>.mdag-legend{display:none!important}${style}</style></head><body style="margin:0"><div id="a" style="width:${width}px;height:${height}px"></div></body></html>`,
    );
    await page.addScriptTag({ content: readFileSync(IIFE, 'utf8') });
    await page.evaluate(() => (window as any).markdag.init());
    await page.evaluate(installInkBounds);
}

export interface DrawOptions {
    // 描いたあとに閉じる枝 (1 行目の文字)
    fold?: string[];
    // 開閉を fold のとおりにそろえる枝。書かなければ、fold を閉じるだけでほかは変えない
    candidates?: string[];
    animate?: boolean;
}

// 描いて、枝を開け閉めし、図を画面の左上に寄せる
export async function drawDiagram(page: Page, source: string, { fold = [], candidates = [], animate = false }: DrawOptions = {}): Promise<void> {
    await page.evaluate(
        async ({ source, fold, candidates, animate }) => {
            const w = window as any;
            const settle = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
            w.__d?.destroy();
            w.__snapshot = null;
            w.__d = w.markdag.render(document.getElementById('a')!, source, { animate, theme: 'dark', onLayout: (snapshot: unknown) => (w.__snapshot = snapshot) });
            await document.fonts.ready;
            await settle();
            const { view } = w.__d;
            if (fold.length + candidates.length > 0) {
                const idOf = (label: string): number => view.nodes.find((node: any) => node.refText === label).id;
                const settled = candidates.map(idOf);
                view.setFolded([...view.getFolded().filter((id: number) => !settled.includes(id)), ...fold.map(idOf)]);
                await settle();
            }
            const bounds = view.contentBounds();
            view.setTransform({ x: 40 - bounds.x, y: 40 - bounds.y, k: 1 });
            await settle();
        },
        { source, fold, candidates, animate },
    );
}

type RawLine = Omit<Line, 'points'>;

// 描いてある要素を、図の座標で読む
export async function readDrawing(page: Page): Promise<Drawing> {
    const raw = await page.evaluate(() => {
        const w = window as any;
        const element = document.getElementById('a')!;
        const { view } = w.__d;
        const nodeOf = (id: number) => view.nodes.find((node: any) => node.id === id);
        const labelOf = (id: number): string => nodeOf(id)?.refText ?? '';
        const paths = [...element.querySelectorAll<SVGPathElement>('path.mdag-edge[data-key]')].filter((path) => path.getAttribute('d'));
        const frameRects = [...element.querySelectorAll<SVGRectElement>('rect.mdag-frame')];
        const labels = [...element.querySelectorAll<SVGTextElement>('text.mdag-frame-label')].filter((label) => label.textContent);
        const circles = [...element.querySelectorAll<SVGCircleElement>('circle.mdag-fold')].filter((circle) => Number(circle.getAttribute('r')) > 0);
        const joints = [...element.querySelectorAll<SVGCircleElement>('circle.mdag-aggregate-point')].filter((circle) => circle.style.display !== 'none');
        const badges = [...element.querySelectorAll<SVGTextElement>('text.mdag-edge-badge')].filter((badge) => badge.textContent);
        // 図の座標をそのまま比べるので、どれも同じ座標系で描かれていることを確かめる
        const reference = paths[0]?.getScreenCTM();
        if (!reference) throw new Error('線がない');
        for (const item of [...paths, ...frameRects, ...labels, ...circles, ...joints, ...badges]) {
            const matrix = item.getScreenCTM()!;
            for (const name of ['a', 'b', 'c', 'd', 'e', 'f'] as const) if (Math.abs(matrix[name] - reference[name]) > 1e-6) throw new Error('線、枠、丸、文字の座標系が違う');
        }
        const inkOf = (item: SVGTextElement) => (window as unknown as InkWindow).inkBounds.textInDiagram(item);
        const numberOf = (item: Element, name: string): number => Number(item.getAttribute(name));

        const placed = w.__snapshot.edges as any[];
        const keyOf = (path: SVGPathElement): { kind: string; source: number; target: number } => {
            const [, kind, source, target] = /^([a-z]+):(?:.*[^0-9])?([0-9]+)>([0-9]+)$/.exec(path.dataset.key!) ?? [];
            if (!kind) throw new Error(`線のキー「${path.dataset.key}」が読めない`);
            return { kind, source: Number(source), target: Number(target) };
        };
        const placedOf = (kind: string, source: number, target: number) => placed.find(({ edge }) => edge.kind === kind && edge.source === source && edge.target === target);
        const lines = paths.map((path): RawLine => {
            const { kind, source, target } = keyOf(path);
            const isMerged = kind === 'aggregate';
            const own = placedOf(kind, source, target);
            const isGathered = own?.aggregate !== undefined;
            const [from, to] = [isMerged ? '集約点' : labelOf(source), isGathered ? '集約点' : labelOf(target)];
            const direction = isMerged ? view.aggregates.find(({ key }: any) => key === path.dataset.key)?.outer : own?.direction;
            return { key: path.dataset.key!, kind, name: `${from} → ${to}`, source: from, target: to, sourceId: isMerged ? null : source, targetId: target, direction: direction ?? 'LR', hasArrow: path.getAttribute('marker-end') !== null, d: path.getAttribute('d')! };
        });
        const drawn = new Set(paths.map((path) => Object.values(keyOf(path)).join()));
        const missing = placed.filter(({ edge }) => edge.source !== edge.target && !drawn.has([edge.kind, edge.source, edge.target].join())).map(({ edge }) => `${edge.kind} ${labelOf(edge.source)} → ${labelOf(edge.target)}`);

        const rects = [...(w.__snapshot.rects as Map<number, { x: number; y: number; width: number; height: number }>)].filter(([, rect]) => rect.width > 0 && rect.height > 0);
        const inverse = reference.inverse();
        const texts = [...element.querySelectorAll<HTMLElement>('.mdag-node .mdag-content')].flatMap((content) => {
            const range = document.createRange();
            range.selectNodeContents(content);
            return [...range.getClientRects()]
                .filter((rect) => rect.width > 0 && rect.height > 0)
                .map((rect) => {
                    const from = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
                    const to = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
                    return { label: content.textContent?.trim() ?? '', left: from.x, right: to.x, top: from.y, bottom: to.y };
                });
        });
        return {
            lines,
            missing,
            nodes: rects.map(([id, rect]) => ({ id, parent: (nodeOf(id)?.parent as number | null | undefined) ?? null, label: labelOf(id), left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height })),
            texts,
            frames: frameRects.map((rect) => {
                let next = rect.nextElementSibling;
                while (next && !next.classList.contains('mdag-frame-label')) next = next.nextElementSibling;
                const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => numberOf(rect, name)) as [number, number, number, number];
                return { label: next?.textContent ?? '', left: x, right: x + width, top: y, bottom: y + height };
            }),
            frameLabels: labels.map((label) => ({ label: label.textContent!, ...inkOf(label) })),
            folds: circles.map((circle) => ({ id: Number(circle.dataset.id), label: labelOf(Number(circle.dataset.id)), x: numberOf(circle, 'cx'), y: numberOf(circle, 'cy'), reach: numberOf(circle, 'r') + (Number.parseFloat(getComputedStyle(circle).strokeWidth) || 0) / 2 })),
            joints: joints.map((circle): [number, number] => [numberOf(circle, 'cx'), numberOf(circle, 'cy')]),
            badges: badges.map((badge) => ({ key: badge.dataset.key!, text: badge.textContent!, at: [numberOf(badge, 'x'), numberOf(badge, 'y')] as [number, number], box: inkOf(badge) })),
        };
    });
    return { ...raw, lines: raw.lines.map((line) => ({ ...line, points: polylineOf(line.d).points })) };
}

export async function draw(page: Page, source: string, options?: DrawOptions): Promise<Drawing> {
    await drawDiagram(page, source, options);
    return readDrawing(page);
}

// ---- 線を読む ----

const isFlat = (a: Point, b: Point): boolean => Math.abs(a[1] - b[1]) <= EPS;
const isUpright = (a: Point, b: Point): boolean => Math.abs(a[0] - b[0]) <= EPS;
const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const distanceToBox = ([x, y]: Point, { left, right, top, bottom }: Box): number => Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));

// d を、角を丸める前の折れ線に戻す。横と縦の線分と、角の丸み (Q) だけでできていない所は faults に入れる
function polylineOf(d: string): { points: Point[]; faults: string[] } {
    const faults: string[] = [];
    const corners: Array<{ at: Point; radius: number }> = [];
    let last: Point = [0, 0];
    for (const [, command, rest] of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
        const numbers = (rest!.match(/-?[0-9.]+(?:e-?[0-9]+)?/g) ?? []).map(Number);
        const to = numbers.slice(-2) as Point;
        if (command === 'Q') {
            const corner = numbers.slice(0, 2) as Point;
            const isRight = (isFlat(last, corner) && isUpright(corner, to)) || (isUpright(last, corner) && isFlat(corner, to));
            if (!isRight) faults.push(`(${corner}) の角が直角でない`);
            const radius = Math.max(distance(last, corner), distance(corner, to));
            if (radius > LINE_RULES.cornerRadius + EPS) faults.push(`(${corner}) の角の半径が ${radius.toFixed(2)}`);
            corners.push({ at: corner, radius });
        } else if (command === 'M' || command === 'L') {
            if (command === 'M' && corners.length > 0) faults.push('線が途切れる');
            if (command === 'L' && !isFlat(last, to) && !isUpright(last, to)) faults.push(`(${last}) から (${to}) が斜め`);
            corners.push({ at: to, radius: 0 });
        } else faults.push(`線分でも角の丸みでもない ${command}`);
        last = to;
    }
    const points: Point[] = [];
    for (const { at } of corners) {
        const [before, previous] = [points.at(-2), points.at(-1)];
        if (previous && distance(previous, at) <= EPS) continue;
        if (before && previous && ((isFlat(before, previous) && isFlat(previous, at)) || (isUpright(before, previous) && isUpright(previous, at)))) {
            const goesOn = (previous[0] - before[0]) * (at[0] - previous[0]) + (previous[1] - before[1]) * (at[1] - previous[1]) > 0;
            if (goesOn) points.pop();
            else faults.push(`(${previous}) で折り返して、同じ所を戻る`);
        }
        points.push(at);
    }
    for (const [index, { at, radius }] of corners.entries()) {
        const turn = points.findIndex((point) => distance(point, at) <= EPS);
        if (index === 0 || turn <= 0 || turn === points.length - 1) continue;
        const shorter = Math.min(distance(points[turn - 1]!, at), distance(at, points[turn + 1]!));
        if (radius > shorter / 2 + EPS && radius > 0) faults.push(`(${at}) の角の半径が、短いほうの線分 ${shorter.toFixed(2)} の半分より大きい`);
        if (radius === 0 && shorter > 1) faults.push(`(${at}) の角が丸くない`);
    }
    return { points, faults };
}

export interface Segment {
    axis: '横' | '縦';
    from: Point;
    to: Point;
    // 横の線分の y、縦の線分の x
    at: number;
    low: number;
    high: number;
}

export function segmentsOf(points: Point[]): Segment[] {
    return points.slice(1).map((to, index) => {
        const from = points[index]!;
        const along = Math.abs(to[0] - from[0]) >= Math.abs(to[1] - from[1]) ? 0 : 1;
        return { axis: along === 0 ? '横' : '縦', from, to, at: from[1 - along]!, low: Math.min(from[along]!, to[along]!), high: Math.max(from[along]!, to[along]!) };
    });
}

const lengthOf = (points: Point[]): number => points.slice(1).reduce((sum, point, index) => sum + distance(points[index]!, point), 0);

// 線分の進む向き
function headingOf({ axis, from, to }: Segment): Side {
    if (axis === '横') return to[0] > from[0] ? '右' : '左';
    return to[1] > from[1] ? '下' : '上';
}

const bendsOf = (line: Line): number => line.points.length - 2;

// 折れ線の始まりから、長さ length の所の点
function pointAlong(points: Point[], length: number): Point {
    let rest = length;
    for (const { from, to } of segmentsOf(points)) {
        const size = distance(from, to);
        if (rest <= size) return [from[0] + ((to[0] - from[0]) * rest) / size, from[1] + ((to[1] - from[1]) * rest) / size];
        rest -= size;
    }
    return points.at(-1)!;
}

// 2 本の折れ線が、始まりから同じ所を通る長さ
function sharedLength(a: Point[], b: Point[]): number {
    const [one, two] = [segmentsOf(a), segmentsOf(b)];
    let shared = 0;
    for (let index = 0; index < Math.min(one.length, two.length); index += 1) {
        const [p, q] = [one[index]!, two[index]!];
        if (distance(p.from, q.from) > EPS || headingOf(p) !== headingOf(q) || Math.abs(p.at - q.at) > EPS) return shared;
        const [own, other] = [p.high - p.low, q.high - q.low];
        shared += Math.min(own, other);
        if (Math.abs(own - other) > EPS) return shared;
    }
    return shared;
}

const overlap = (a1: number, a2: number, b1: number, b2: number): number => Math.min(a2, b2) - Math.max(a1, b1);

// 線分が、矩形の内側を通る長さ。辺に触れるだけは 0
function runInside({ axis, at, low, high }: Segment, box: Box, depth = EPS): number {
    const [near, far, start, end] = axis === '横' ? [box.top, box.bottom, box.left, box.right] : [box.left, box.right, box.top, box.bottom];
    return at > near + depth && at < far - depth ? Math.max(0, overlap(low, high, start + depth, end - depth)) : 0;
}

const passesThrough = (line: Line, box: Box): boolean => segmentsOf(line.points).some((segment) => runInside(segment, box) > 0);

// 線が、枠の辺を横切る所と、その辺。線の進む順
export function crossedSides(line: Line, frame: Box): Array<{ side: Side; at: Point }> {
    return segmentsOf(line.points).flatMap((segment) => {
        const { axis, at, low, high } = segment;
        const edges: Array<[Side, number]> = axis === '横' ? [['左', frame.left], ['右', frame.right]] : [['上', frame.top], ['下', frame.bottom]];
        const [start, end] = axis === '横' ? [frame.top, frame.bottom] : [frame.left, frame.right];
        if (at <= start || at >= end) return [];
        const found = edges.filter(([, edge]) => low < edge && high > edge).map(([side, edge]) => ({ side, at: (axis === '横' ? [edge, at] : [at, edge]) as Point }));
        return ['左', '上'].includes(headingOf(segment)) ? found.reverse() : found;
    });
}

// 1 本に見せる組: 同じノードから出る線、同じ集約点から出る線、同じ集約点に集まる線
const isOneTrunk = (a: Line, b: Line): boolean =>
    (a.sourceId !== null && a.sourceId === b.sourceId) || (a.sourceId === null && b.sourceId === null && distance(a.points[0]!, b.points[0]!) <= 1) || (a.target === '集約点' && b.target === '集約点' && distance(a.points.at(-1)!, b.points.at(-1)!) <= 1);

// 2 本の線が、横と縦で交わる点。端の点が触れるだけのものは数えない
export function crossingsOf(a: Line, b: Line): Point[] {
    const found: Point[] = [];
    for (const one of segmentsOf(a.points)) {
        for (const two of segmentsOf(b.points)) {
            if (one.axis === two.axis) continue;
            const [flat, upright] = one.axis === '横' ? [one, two] : [two, one];
            const isInside = upright.at > flat.low + TOL && upright.at < flat.high - TOL && flat.at > upright.low + TOL && flat.at < upright.high - TOL;
            if (isInside && !found.some((point) => distance(point, [upright.at, flat.at]) < 1.5)) found.push([upright.at, flat.at]);
        }
    }
    return found;
}

// ほかの線との交わり。同じノードから出る線どうしは 1 本にまとまるので数えない。「種類 線の名前」 → 数
function crossingCounts(drawing: Drawing, line: Line): Record<string, number> {
    const counts = drawing.lines
        .filter((other) => other !== line && !isOneTrunk(line, other))
        .map((other): [string, number] => [`${other.kind} ${other.name}`, crossingsOf(line, other).length]);
    return Object.fromEntries(counts.filter(([, count]) => count > 0));
}

// 許した回数より多く交わる線。allowed は「種類 線の名前」 → 許す回数
export const extraCrossings = (drawing: Drawing, line: Line, allowed: Record<string, number> = {}): Array<[string, number]> =>
    Object.entries(crossingCounts(drawing, line)).filter(([name, count]) => count > (allowed[name] ?? 0));

// ---- 名前で引く ----

function only<T>(found: T[], what: string): T {
    if (found.length !== 1) throw new Error(`${what} がちょうど 1 つでない (${found.length})`);
    return found[0]!;
}

export const lineOf = (drawing: Drawing, name: string): Line =>
    only(
        drawing.lines.filter((line) => line.name === name),
        `線「${name}」(${drawing.lines.map((line) => line.name).join('、')})`,
    );
export const nodeOf = (drawing: Drawing, label: string): NodeBox =>
    only(
        drawing.nodes.filter((node) => node.label === label),
        `ノード「${label}」`,
    );
export const frameOf = (drawing: Drawing, label: string): Labeled =>
    only(
        drawing.frames.filter((frame) => frame.label === label),
        `枠「${label}」`,
    );
export const foldOf = (drawing: Drawing, label: string): Fold =>
    only(
        drawing.folds.filter((fold) => fold.label === label),
        `「${label}」の開閉の丸`,
    );

// ---- 出る所と入る所 ----

const centerX = ({ left, right }: Box): number => (left + right) / 2;

const endNode = (drawing: Drawing, line: Line, id: number | null): NodeBox =>
    only(
        drawing.nodes.filter((node) => node.id === id),
        `${line.name} の端のノード`,
    );

// 線の出る辺と、その辺のどこか。横から出るときは「下線」「題」、上下から出るときは「中央」。決まった所でなければ、ずれを書く
export function exitOf(drawing: Drawing, line: Line): string {
    const node = endNode(drawing, line, line.sourceId);
    const first = segmentsOf(line.points)[0]!;
    const side = headingOf(first);
    const [x, y] = first.from;
    if (side === '左' || side === '右') {
        const gap = side === '右' ? x - node.right : node.left - x;
        return `${side} ${heightOn(node, y)}${Math.abs(gap) <= 1 ? '' : ` (辺から ${gap.toFixed(1)})`}`;
    }
    const fold = drawing.folds.find(({ id }) => id === line.sourceId);
    const start = side === '上' ? node.top : fold && fold.y > node.bottom + 1 ? fold.y + fold.reach : node.bottom;
    return `${side} ${widthOn(node, x)}${Math.abs(y - start) <= 1.5 ? '' : ` (辺から ${Math.abs(y - start).toFixed(1)})`}`;
}

// 線の入る辺と、その辺のどこか。矢印は、題の高さ (手前の段をなくすための幅の中) なら「題」
export function entryOf(drawing: Drawing, line: Line): string {
    const node = endNode(drawing, line, line.target === '集約点' ? null : line.targetId);
    const last = segmentsOf(line.points).at(-1)!;
    const side = ({ 右: '左', 左: '右', 下: '上', 上: '下' } as const)[headingOf(last)];
    const [x, y] = last.to;
    if (side === '左' || side === '右') {
        const gap = side === '左' ? node.left - x : x - node.right;
        // 横から入る矢印の線は、箱の左の端で終わる。右と、兄弟のすき間から入る左は、上から入る矢印と同じだけ手前
        const isAtSide = gap >= -1 && gap <= LINE_RULES.arrowGap + 1;
        const hasTree = drawing.lines.some((other) => other.kind === 'tree' && other.targetId === line.targetId);
        const shift = hasTree ? LINE_RULES.titleShift.withTree : LINE_RULES.titleShift.alone;
        const isAtTitle = line.kind !== 'tree' && Math.abs(y - node.top - LINE_RULES.titleMiddle) <= shift + TOL;
        return `${side} ${isAtTitle ? '題' : heightOn(node, y)}${isAtSide ? '' : ` (辺から ${gap.toFixed(1)})`}`;
    }
    const fold = drawing.folds.find(({ id }) => id === line.targetId);
    const edge = side === '上' ? node.top : fold && fold.y > node.bottom + 1 ? fold.y + fold.reach : node.bottom;
    const gap = Math.abs(y - edge) - (line.kind === 'tree' ? 0 : LINE_RULES.arrowGap);
    return `${side} ${widthOn(node, x)}${Math.abs(gap) <= 1.5 ? '' : ` (辺から ${Math.abs(y - edge).toFixed(1)})`}`;
}

function heightOn(node: Box, y: number): string {
    if (Math.abs(y - node.bottom) <= 1) return '下線';
    const off = y - node.top - LINE_RULES.titleMiddle;
    return Math.abs(off) <= 1 ? '題' : `題${off > 0 ? '+' : ''}${off.toFixed(1)}`;
}

function widthOn(node: Box, x: number): string {
    const off = x - centerX(node);
    return Math.abs(off) <= 1 ? '中央' : `中央${off > 0 ? '+' : ''}${off.toFixed(0)}`;
}

// ---- 決まり ----

const shorten = (value: number): string => String(Math.round(value * 10) / 10);
const placeOf = ({ axis, at, low, high }: Segment): string => (axis === '横' ? `y ${shorten(at)}、x ${shorten(low)}〜${shorten(high)}` : `x ${shorten(at)}、y ${shorten(low)}〜${shorten(high)}`);

interface Edge {
    at: number;
    low: number;
    high: number;
    name: string;
}
// 線分と同じ向きの、ノードの辺と枠の辺
const nodeEdges = (drawing: Drawing, axis: Segment['axis']): Edge[] =>
    drawing.nodes.flatMap(({ label, left, right, top, bottom }) => (axis === '横' ? [top, bottom].map((at) => ({ at, low: left, high: right, name: label })) : [left, right].map((at) => ({ at, low: top, high: bottom, name: label }))));
const frameEdges = (drawing: Drawing, axis: Segment['axis']): Edge[] =>
    drawing.frames.flatMap(({ label, left, right, top, bottom }) =>
        axis === '横'
            ? [{ at: top, low: left, high: right, name: `${label} の枠の上の辺` }, { at: bottom, low: left, high: right, name: `${label} の枠の下の辺` }]
            : [{ at: left, low: top, high: bottom, name: `${label} の枠の左の辺` }, { at: right, low: top, high: bottom, name: `${label} の枠の右の辺` }],
    );

// 線分と辺が並ぶ所で、辺の反対側にあるいちばん近い辺までの距離。すき間の広さを測る
function roomAcross(drawing: Drawing, segment: Segment, edge: Edge): number {
    const [low, high] = [Math.max(segment.low, edge.low), Math.min(segment.high, edge.high)];
    const isBeyond = (other: Edge): boolean => (edge.at < segment.at ? other.at > segment.at : other.at < segment.at) && overlap(low, high, other.low, other.high) > 0;
    return Math.min(...[...nodeEdges(drawing, segment.axis), ...frameEdges(drawing, segment.axis)].filter(isBeyond).map((other) => Math.abs(other.at - segment.at)));
}

// 線の形: 横と縦の線分だけで、角は半径 6px まで
function shapeFaults(drawing: Drawing): string[] {
    return [...drawing.missing.map((name) => `引けなかった線 ${name}`), ...drawing.lines.flatMap((line) => polylineOf(line.d).faults.map((fault) => `${line.name}: ${fault}`))];
}

// 線が、ノード (自分の始点と行き先も)、枠のラベル、開閉の丸 (自分の始点を除く) の上を通る所
function coveredThings(drawing: Drawing, line: Line): string[] {
    const segments = segmentsOf(line.points);
    const things = [...drawing.nodes.map((box) => ({ name: `ノード ${box.label}`, box })), ...drawing.texts.map((box) => ({ name: `文字 ${box.label}`, box })), ...drawing.frameLabels.map((box) => ({ name: `枠のラベル ${box.label}`, box }))];
    const covered = things.flatMap(({ name, box }) => {
        const hit = segments.find((segment) => runInside(segment, box) > 0);
        return hit ? [`${line.name} が ${name} の上を通る (${placeOf(hit)})`] : [];
    });
    const folds = drawing.folds.filter((fold) => fold.id !== line.sourceId).flatMap(({ label, x, y, reach }) => {
        const hit = segments.find(({ axis, at, low, high }) => {
            const [across, along] = axis === '横' ? [y, x] : [x, y];
            return Math.hypot(across - at, Math.max(low - along, 0, along - high)) < reach - 1;
        });
        return hit ? [`${line.name} が ${label} の開閉の丸の上を通る (${placeOf(hit)})`] : [];
    });
    return [...covered, ...folds];
}

// 自分の始点か行き先と、隣のノードの間が 10px より狭くて、線がその間の真ん中を通る所。
// 上から下の枠の中の、兄弟のすき間から外へ出る線は、下線の高さで出てこの形になる
function isBetweenSiblings(drawing: Drawing, line: Line, next: NodeBox): boolean {
    return drawing.nodes
        .filter(({ id }) => id === line.sourceId || id === line.targetId)
        .some((own) => {
            const [low, high] = own.right <= next.left ? [own.right, next.left] : [next.right, own.left];
            const isNarrow = high >= low && high - low < 2 * LINE_RULES.nodeRoom.side && overlap(own.top, own.bottom, next.top, next.bottom) > 0;
            return isNarrow && segmentsOf(line.points).some(({ axis, at }) => axis === '縦' && Math.abs(at - (low + high) / 2) <= 1);
        });
}

// ほかのノードとの空きが、左右 5px、上 1px、下 6px より狭い所。すき間そのものが狭ければ、その真ん中を通っていればよい
function tightPlaces(drawing: Drawing, line: Line): string[] {
    const { side, top, bottom } = LINE_RULES.nodeRoom;
    return segmentsOf(line.points).flatMap((segment) =>
        drawing.nodes
            .filter(({ id }) => id !== line.sourceId && id !== line.targetId)
            .flatMap((node) => {
                const around = { left: node.left - side, right: node.right + side, top: node.top - top, bottom: node.bottom + bottom };
                if (runInside(segment, node) > 0 || runInside(segment, around, 0.2) === 0) return [];
                const edges = nodeEdges({ ...drawing, nodes: [node] }, segment.axis).filter((edge) => overlap(segment.low, segment.high, edge.low, edge.high) > 0);
                if (isBetweenSiblings(drawing, line, node)) return [];
                if (edges.length === 0) return [`${line.name} の端が ${node.label} に近い (${placeOf(segment)})`];
                const near = edges.sort((a, b) => Math.abs(a.at - segment.at) - Math.abs(b.at - segment.at))[0]!;
                const room = Math.abs(near.at - segment.at);
                return Math.abs(roomAcross(drawing, segment, near) - room) <= 1 ? [] : [`${line.name} と ${node.label} の間が ${shorten(room)} (${placeOf(segment)})`];
            }),
    );
}

// 枠の辺と並んで走る所が、辺から 13.5px より近い所。辺ともう片方の物の間が狭ければ、その真ん中を通っていればよい
function nearFrameSides(drawing: Drawing, line: Line): string[] {
    const { distance: least, length } = LINE_RULES.frameSide;
    return segmentsOf(line.points).flatMap((segment) =>
        frameEdges(drawing, segment.axis)
            .filter(({ at, low, high }) => Math.abs(at - segment.at) < least && overlap(segment.low, segment.high, low, high) > length)
            .flatMap((edge) => {
                const room = Math.abs(edge.at - segment.at);
                return Math.abs(roomAcross(drawing, segment, edge) - room) <= 1 ? [] : [`${line.name} が ${edge.name}から ${shorten(room)} を並ぶ (${placeOf(segment)})`];
            }),
    );
}

const isAhead = (drawing: Drawing, line: Line): boolean => {
    const [[x, y], target] = [line.points[0]!, drawing.nodes.find(({ id }) => id === line.targetId)];
    // 名前が空のノードと、届いていない画像だけのノードには、大きさがない
    if (!target) return false;
    return line.direction === 'LR' ? target.left > x : target.top > y;
};

// 集約点から出る 1 本が、元の項目の枠の中を通る所か。枠の中の向きが外と違えば、そこで横へ寄るのは、戻る動きではない
function isAcrossOwnFrame(drawing: Drawing, line: Line, { axis, at, low, high }: Segment): boolean {
    const [start, end] = [line.points[0]!, line.points.at(-1)!];
    const isTurned = gatheredLines(drawing).some(({ points, direction }) => distance(points.at(-1)!, start) <= 1 && direction !== line.direction);
    const ends: Point[] = axis === '横' ? [[low, at], [high, at]] : [[at, low], [at, high]];
    const holds = ({ left, right, top, bottom }: Box, [x, y]: Point): boolean => left <= x && x <= right && top <= y && y <= bottom;
    return line.kind === 'aggregate' && isTurned && drawing.frames.some((frame) => [start, ...ends].every((point) => holds(frame, point)) && !holds(frame, end));
}

// 戻る線でないのに、進む向きと逆へ戻る所
function backwardSteps(drawing: Drawing, line: Line): string[] {
    if (!isAhead(drawing, line)) return [];
    const back = line.direction === 'LR' ? '左' : '上';
    return segmentsOf(line.points)
        .filter((segment) => headingOf(segment) === back && segment.high - segment.low > TOL && !isAcrossOwnFrame(drawing, line, segment))
        .map((segment) => `${line.name} が${back}へ戻る (${placeOf(segment)})`);
}

// 矢印の手前のまっすぐが短い所
function shortArrowRuns(line: Line): string[] {
    const last = segmentsOf(line.points).at(-1)!;
    return line.hasArrow && last.high - last.low < LINE_RULES.arrowRun - EPS ? [`${line.name} の矢印の手前が ${shorten(last.high - last.low)}`] : [];
}

// 重なってよい組: 1 本に見せる組と、同じ行き先へ入る矢印
const mayOverlap = (a: Line, b: Line): boolean => isOneTrunk(a, b) || (a.kind !== 'tree' && b.kind !== 'tree' && a.targetId === b.targetId);

// 別のまとまりの線が、近すぎるまま並ぶ所。進む向きに沿う所 (行の間) は広げない決まりなので、3px まで詰めてよい
function closePairs(drawing: Drawing): string[] {
    const { distance: least, length } = LINE_RULES.closeLines;
    const found: string[] = [];
    for (const [index, a] of drawing.lines.entries()) {
        for (const b of drawing.lines.slice(index + 1)) {
            if (mayOverlap(a, b)) continue;
            for (const one of segmentsOf(a.points)) {
                for (const two of segmentsOf(b.points)) {
                    if (one.axis !== two.axis) continue;
                    const [gap, beside] = [Math.abs(one.at - two.at), overlap(one.low, one.high, two.low, two.high)];
                    const along = (line: Line) => (line.direction === 'LR') === (one.axis === '横');
                    const [room, reach] = along(a) && along(b) ? [LINE_RULES.tightest - TOL, LINE_RULES.frameSide.length] : [least, length];
                    if (gap < room && beside > reach) found.push(`${a.name} と ${b.name} が ${shorten(gap)} で並ぶ (${placeOf(one)})`);
                }
            }
        }
    }
    return found;
}

// 同じノードから出る線が、出口から 12px までか、行き先のすぐ手前で枝分かれする所
function badBranches(drawing: Drawing): string[] {
    const found = new Set<string>();
    const lines = drawing.lines.filter((line) => line.kind !== 'aggregate' && line.target !== '集約点');
    for (const line of lines) {
        for (const other of lines) {
            if (other === line || other.sourceId !== line.sourceId || distance(other.points[0]!, line.points[0]!) > 1) continue;
            const shared = sharedLength(line.points, other.points);
            const rest = lengthOf(line.points) - shared;
            if (shared < LINE_RULES.leave - EPS) found.add(`${line.name} と ${other.name} が出口から ${shorten(shared)} で分かれる`);
            // まっすぐ届く矢印からは、子の 12px 手前と決まっている分かれ目の線が分かれていく
            const least = line.hasArrow && bendsOf(line) > 0 ? LINE_RULES.arrowRun : LINE_RULES.split.child;
            if (rest > EPS && rest < least - EPS) found.add(`${line.name} が行き先の ${shorten(rest)} 手前で ${other.name} と分かれる (${pointAlong(line.points, shared).map(shorten).join(', ')})`);
        }
    }
    return [...found];
}

const boxesMeet = (a: Box, b: Box): boolean => overlap(a.left, a.right, b.left, b.right) > EPS && overlap(a.top, a.bottom, b.top, b.bottom) > EPS;

// ×N が、線 (自分の線も)、ノード、枠のラベルと辺、開閉の丸、ほかの ×N に重なる所
function coveredBadges(drawing: Drawing): string[] {
    return drawing.badges.flatMap((badge) => {
        const { box } = badge;
        const isAcross = (edge: Edge, axis: Segment['axis']): boolean => {
            const [near, far, start, end] = axis === '横' ? [box.top, box.bottom, box.left, box.right] : [box.left, box.right, box.top, box.bottom];
            return edge.at > near && edge.at < far && overlap(edge.low, edge.high, start, end) > 0;
        };
        const met = [
            ...drawing.lines.filter((line) => passesThrough(line, box)).map((line) => `線 ${line.name}`),
            ...drawing.nodes.filter((node) => boxesMeet(node, box)).map(({ label }) => `ノード ${label}`),
            ...drawing.frameLabels.filter((label) => boxesMeet(label, box)).map(({ label }) => `枠のラベル ${label}`),
            ...(['横', '縦'] as const).flatMap((axis) => frameEdges(drawing, axis).filter((edge) => isAcross(edge, axis)).map(({ name }) => name)),
            ...drawing.folds.filter(({ x, y, reach }) => distanceToBox([x, y], box) < reach - TOL).map(({ label }) => `${label} の開閉の丸`),
            ...drawing.badges.filter((other) => other !== badge && boxesMeet(other.box, box)).map(({ key }) => `${key} の ×N`),
        ];
        return met.map((thing) => `${badge.key} の ${badge.text} が ${thing} に重なる`);
    });
}

// 線が、文字 (ノード、枠のラベル、×N) と開閉の丸にかかる所と、ノードに近すぎる所
export const coveredPlaces = (drawing: Drawing): string[] => [...drawing.lines.flatMap((line) => [...coveredThings(drawing, line), ...tightPlaces(drawing, line)]), ...coveredBadges(drawing)];

// 図の全部の線で、線の決まりを破る所
export function brokenRules(drawing: Drawing): string[] {
    return [
        ...shapeFaults(drawing),
        ...coveredPlaces(drawing),
        ...drawing.lines.flatMap((line) => [...nearFrameSides(drawing, line), ...backwardSteps(drawing, line), ...shortArrowRuns(line)]),
        ...closePairs(drawing),
        ...badBranches(drawing),
    ];
}

// ---- 集約 ----

export const gatheredLines = (drawing: Drawing): Line[] => drawing.lines.filter(({ target }) => target === '集約点');

// 集約点に集まる線と、丸と、そこから出る 1 本のつながりが決まりと違う所。
// 丸は、全部の線が集まって 1 本になる所にある (その手前で、全部がもう 1 本になっていない)
export function gatheringFaults(drawing: Drawing): string[] {
    return drawing.lines
        .filter(({ kind }) => kind === 'aggregate')
        .flatMap((merged) => {
            const start = merged.points[0]!;
            const gathered = gatheredLines(drawing).filter(({ points }) => distance(points.at(-1)!, start) <= 1);
            const place = start.map(shorten).join(', ');
            if (gathered.length < 2) return [`${merged.name} の始まり (${place}) に集まる線が ${gathered.length} 本`];
            const [first, ...others] = gathered.map(({ points }) => [...points].reverse());
            const early = Math.min(...others.map((points) => sharedLength(first!, points)));
            return [
                ...(drawing.joints.some((joint) => distance(joint, start) <= 1) ? [] : [`${merged.name} の始まり (${place}) に集約点の丸がない`]),
                ...gathered.filter(({ hasArrow }) => hasArrow).map(({ name }) => `${name} に矢じりがある`),
                ...(merged.hasArrow ? [] : [`${merged.name} に矢じりがない`]),
                ...(early > 1 ? [`集約点の ${shorten(early)} 手前で、${gathered.map(({ source }) => source).join('、')} の線がもう 1 本になっている (${place})`] : []),
            ];
        });
}
