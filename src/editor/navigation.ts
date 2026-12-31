// 矢印キーで選ぶノードと、名前の入力へ移る先を決める (DOM を使わない)。
// 矢印キーでは、押した向きで見た目にいちばん近いノードを選ぶ。親子や兄弟かによらず、見えているノードの箱と線だけで決める (nearestTarget)。
// 何も選んでいないときは、カーソルにいちばん近い見えているノード (カーソルがウィンドウの外ならルート) を選ぶ。
// 名前の入力へ移る先 (Shift+Tab と、移るキーの Enter) は、木の形と文書の順 (書いた順) だけで決める: 親と、同じ親の子の前と後 (端では回らない)。
// 見える所まで図を動かすこと、行き先がないときの反応、複数の選択のどのノードから動くかは呼ぶ側が受け持つ
import type { Direction, OutlineNode, Rect } from '../core';

// KeyboardEvent の key と同じ名前
export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
// 木の形は parent だけで受け取る。子と兄弟の文書の順は配列の順
export type NavigationNode = Pick<OutlineNode, 'id' | 'parent'>;
export interface Point {
    x: number;
    y: number;
}
// 書いた順で移る先。parent は親、previous と next は同じ親の子の 1 つ前と 1 つ後
export type OutlineStep = 'parent' | 'previous' | 'next';
// 親を含まない枠の根と、枠の中の向き
export interface SiblingFrame {
    roots: readonly number[];
    direction: Direction;
}

// 見えている線の両端のノード (木の線と relations の線。閉じた枝の中への線は、見えている代表のノード)
export interface NavigationLine {
    source: number;
    target: number;
}
// 行き先を決めるのに見るもの。boxes は見えているノードの箱 (画面の外のノードも入る。図の座標で、動き終えた位置)。
// directions は選んだノードの向き (outer は親の範囲の向き、inner は子が並ぶ向き。ルートの outer は自分の向き)。frames は内側の枠が先
export interface ArrowScene {
    boxes: ReadonlyMap<number, Rect>;
    lines: readonly NavigationLine[];
    directions: { outer: Direction; inner: Direction };
    frames: readonly SiblingFrame[];
}
// 来た道の 1 つ。from から key で動いた
export interface ArrowStep {
    from: number;
    key: ArrowKey;
}

// 向きごとの、線をさかのぼるキーと、線を進むキー
const KEYS: Record<Direction, { parent: ArrowKey; child: ArrowKey }> = {
    LR: { parent: 'ArrowLeft', child: 'ArrowRight' },
    TB: { parent: 'ArrowUp', child: 'ArrowDown' },
};

// 点から箱までの距離 (箱の中なら 0) と、箱の中心までの距離
function distances(point: Point, rect: Rect): [number, number] {
    const toBox = Math.hypot(Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width)), Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height)));
    const toCenter = Math.hypot(point.x - (rect.x + rect.width / 2), point.y - (rect.y + rect.height / 2));
    return [toBox, toCenter];
}

// ノード from と兄弟が並ぶ向き。outer は親の範囲の向き。親を含まない枠の根どうしは、その枠の向きで並ぶ
export function siblingDirection(outer: Direction, from: number, frames: readonly SiblingFrame[]): Direction {
    return frames.find((frame) => frame.roots.includes(from))?.direction ?? outer;
}

// ノード from から step の先 (書いた順の親か兄弟)。見えているかによらない。移る先がなければ (ルートの親、最初の兄弟の前、最後の兄弟の後) null
export function outlineTarget(step: OutlineStep, from: number, nodes: readonly NavigationNode[]): number | null {
    const node = nodes.find((item) => item.id === from);
    if (!node) return null;
    if (step === 'parent') return node.parent;
    const siblings = nodes.flatMap((item) => (item.parent === node.parent ? [item.id] : []));
    const index = siblings.indexOf(from);
    return siblings[index + (step === 'next' ? 1 : -1)] ?? null;
}

// 何も選んでいないときに矢印キーで選ぶノード。pointer はカーソルの位置 (rects と同じ座標) で、ウィンドウの外なら null。
// カーソルがウィンドウの外か、見えているノードがなければルート
export function startNode(pointer: Point | null, nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>): number | null {
    const root = nodes.find((node) => node.parent === null)?.id ?? null;
    if (pointer === null) return root;
    let best: { id: number; toBox: number; toCenter: number } | null = null;
    for (const node of nodes) {
        const rect = rects.get(node.id);
        if (!rect) continue;
        const [toBox, toCenter] = distances(pointer, rect);
        // 箱までの距離で比べ、同じ (どちらの箱の中にもある) なら中心までの距離で比べる
        if (!best || toBox < best.toBox || (toBox === best.toBox && toCenter < best.toCenter)) best = { id: node.id, toBox, toCenter };
    }
    return best?.id ?? root;
}

const OPPOSITE: Record<ArrowKey, ArrowKey> = {
    ArrowLeft: 'ArrowRight',
    ArrowRight: 'ArrowLeft',
    ArrowUp: 'ArrowDown',
    ArrowDown: 'ArrowUp',
};

// 位置と長さの差がこれ以下なら同じとみなす (px)。辺が重なっていても、これ以下なら先にあるとみなす
const SAME_TOLERANCE = 2;
// ほぼ真横とみなすのは、横のずれがすき間のこの倍数を超えるもの
const SIDEWAYS_RATIO = 2;
// ほぼ真横のものを行き先から外す、横のずれの境目 (px)
const SIDEWAYS_LIMIT_HORIZONTAL = 50;
const SIDEWAYS_LIMIT_VERTICAL = 80;
// 近さは (すき間 + 横のずれ × SHIFT_COST) × 重み
const SHIFT_COST = 2;
const DIAGONAL_WEIGHT = 1.5;
const SIDEWAYS_WEIGHT = 3;
// いちばん小さい値のこの倍数 + SAME_TOLERANCE までは、同じ近さとみなす
const TIE_RATIO = 1.1;

// 押した向きにそろえた箱。start と end は進む向き (先ほど大きい)、sideStart と sideEnd は直角の向き (下か右ほど大きい)
interface FacingBox {
    start: number;
    end: number;
    sideStart: number;
    sideEnd: number;
}

// 押した向きにあるノード。gap はすき間、shift は横のずれ (上か左なら負、正面なら 0)、linked は線の先か
interface Candidate {
    id: number;
    box: FacingBox;
    gap: number;
    shift: number;
    linked: boolean;
}

function facingBox(key: ArrowKey, rect: Rect): FacingBox {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    switch (key) {
        case 'ArrowRight':
            return { start: rect.x, end: right, sideStart: rect.y, sideEnd: bottom };
        case 'ArrowLeft':
            return { start: -right, end: -rect.x, sideStart: rect.y, sideEnd: bottom };
        case 'ArrowDown':
            return { start: rect.y, end: bottom, sideStart: rect.x, sideEnd: right };
        case 'ArrowUp':
            return { start: -bottom, end: -rect.y, sideStart: rect.x, sideEnd: right };
    }
}

function isEmpty({ width, height }: Rect): boolean {
    return width === 0 || height === 0;
}

function sideShift(own: FacingBox, other: FacingBox): number {
    if (other.sideStart > own.sideEnd) return other.sideStart - own.sideEnd;
    if (other.sideEnd < own.sideStart) return other.sideEnd - own.sideStart;
    return 0;
}

// 線の向きのキーを押したときの、from と線でつながる隣。枠の根どうしは枠の向きに並ぶので、そのあいだの線をさかのぼるキーは枠の向きで決まる
// (枠が入れ子なら、両端が根になっているいちばん内側の枠)
function lineEnds(key: ArrowKey, from: number, scene: ArrowScene): Set<number> {
    const { directions, frames, lines } = scene;
    const ends = new Set<number>();
    for (const { source, target } of lines) {
        if (source === from && key === KEYS[directions.inner].child) ends.add(target);
        if (target !== from) continue;
        const shared = frames.find((frame) => frame.roots.includes(from) && frame.roots.includes(source));
        if (key === KEYS[shared?.direction ?? directions.outer].parent) ends.add(source);
    }
    return ends;
}

// 押した側の辺より先にあり、中心も押した向きにあるノード
function candidatesAhead(key: ArrowKey, rect: Rect, scene: ArrowScene, ends: ReadonlySet<number>): Candidate[] {
    const own = facingBox(key, rect);
    const isOwnEmpty = isEmpty(rect);
    const candidates: Candidate[] = [];
    for (const [id, other] of scene.boxes) {
        const box = facingBox(key, other);
        const gap = box.start - own.end;
        // 名前が空の項目は大きさが 0 で、縦に並ぶ兄弟の左の辺とちょうど同じ所に立つ。重なりを許すと、兄弟の ← の行き先になり、
        // 空の項目からも → で兄弟へ動いてしまう
        const ahead = isOwnEmpty || isEmpty(other) ? gap > SAME_TOLERANCE : gap >= -SAME_TOLERANCE;
        if (!ahead || box.start + box.end <= own.start + own.end) continue;
        candidates.push({ id, box, gap, shift: sideShift(own, box), linked: ends.has(id) });
    }
    return candidates;
}

// other が item の手前に見えているか (item へ動くと other を飛び越すか)
function isInFront(other: Candidate, item: Candidate): boolean {
    return (
        item.gap - other.gap > SAME_TOLERANCE &&
        Math.abs(other.shift) - Math.abs(item.shift) <= SAME_TOLERANCE &&
        (other.shift === 0 || Math.sign(other.shift) === Math.sign(item.shift))
    );
}

function isSideways({ gap, shift }: Candidate): boolean {
    return Math.abs(shift) > Math.max(gap, 0) * SIDEWAYS_RATIO;
}

function isTooFarSideways(key: ArrowKey, item: Candidate): boolean {
    const limit = key === 'ArrowLeft' || key === 'ArrowRight' ? SIDEWAYS_LIMIT_HORIZONTAL : SIDEWAYS_LIMIT_VERTICAL;
    return !item.linked && isSideways(item) && Math.abs(item.shift) > limit;
}

// 手前を飛び越さずに動けるノード。手前にあるかは、ほぼ真横で外すノードも入れて見る (先に外すと、その奥へ動いて飛び越す)
function reachableFrom(key: ArrowKey, candidates: readonly Candidate[]): Candidate[] {
    return candidates.filter((item) => !isTooFarSideways(key, item) && !candidates.some((other) => isInFront(other, item)));
}

function weightOf(item: Candidate): number {
    if (item.linked || item.shift === 0) return 1;
    return isSideways(item) ? SIDEWAYS_WEIGHT : DIAGONAL_WEIGHT;
}

function distanceOf(item: Candidate): number {
    return (Math.max(item.gap, 0) + Math.abs(item.shift) * SHIFT_COST) * weightOf(item);
}

// measure の値が、いちばん小さいものと同じとみなせるもの
function smallest(items: readonly Candidate[], measure: (item: Candidate) => number, limitOf: (min: number) => number): Candidate[] {
    const measured = items.map((item) => ({ item, value: measure(item) }));
    const limit = limitOf(measured.reduce((min, { value }) => Math.min(min, value), Infinity));
    return measured.filter(({ value }) => value <= limit).map(({ item }) => item);
}

// いちばん近いノード。近さが同じなら、線の先、中心のずれが小さいもの、上 (↑ ↓ では左) にあるものの順で決める
function nearestOf(own: FacingBox, reachable: readonly Candidate[]): Candidate | undefined {
    const centerShift = ({ box }: Candidate): number => Math.abs(box.sideStart + box.sideEnd - own.sideStart - own.sideEnd) / 2;
    const close = smallest(reachable, distanceOf, (min) => min * TIE_RATIO + SAME_TOLERANCE);
    const linked = close.filter((item) => item.linked);
    const centered = smallest(linked.length > 0 ? linked : close, centerShift, (min) => min + SAME_TOLERANCE);
    return smallest(centered, ({ box }) => box.sideStart, (min) => min)[0];
}

// 進む向きで、小さいほうの箱の半分以上が重なるか (← → なら同じ列、↑ ↓ なら同じ段)
function isSameRank(a: FacingBox, b: FacingBox): boolean {
    const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
    return overlap * 2 >= Math.min(a.end - a.start, b.end - b.start);
}

// ノード from から、押した向きで見た目にいちばん近いノード。手前に見えているノードは飛び越さない。行き先がなければ null。
// trail は来た道 (終わりがいちばん新しい)。直前と反対のキーでは、線でつながる来たノードが行き先と同じ列か段にあれば、来たノードへ戻る。
// 返す trail は、戻ったら 1 つ短く、ほかへ動いたら 1 つ長い
export function nearestTarget(key: ArrowKey, from: number, scene: ArrowScene, trail: readonly ArrowStep[]): { to: number | null; trail: readonly ArrowStep[] } {
    const rect = scene.boxes.get(from);
    if (!rect) return { to: null, trail };
    const own = facingBox(key, rect);
    const reachable = reachableFrom(key, candidatesAhead(key, rect, scene, lineEnds(key, from, scene)));
    const nearest = nearestOf(own, reachable);
    if (!nearest) return { to: null, trail };
    const last = trail.at(-1);
    const cameFrom = last?.key === OPPOSITE[key] ? last.from : undefined;
    const back = reachable.find((item) => item.id === cameFrom && item.linked && isSameRank(item.box, nearest.box));
    const to = (back ?? nearest).id;
    return { to, trail: to === cameFrom ? trail.slice(0, -1) : [...trail, { from, key }] };
}
