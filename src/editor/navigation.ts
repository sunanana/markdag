// 矢印キーで選ぶノードを決める (DOM を使わない)。木の形 (親) と、画面に見えているノードの矩形と、選んだノードのいる範囲の向きだけで決める。
// 左から右 (LR) の範囲では ← は親、→ は見えている子のうち画面でいちばん上のもの、↑ ↓ は同じ親の見えている子を画面の上下の順に並べた前と後
// (端では反対の端へ回る)。上から下 (TB) の範囲ではこれを 90° 回し、↑ は親、↓ は画面でいちばん左の子、← → は画面の左右の順の前と後
// (chain でつないで縦に並んだ子は 1 つの列とみて、列の中は上からの順)。
// 向きの違う範囲の境目にいるノードでは、親と兄弟は外側 (親の範囲) の向き、子は内側 (自分の子が並ぶ) の向きで決める (arrowTargetAcross)。
// 親を含まない枠 (兄弟だけを囲み、外と違う向きで並ぶ範囲。SiblingFrame) は親の範囲とみなす: 枠の根は、兄弟へ移るキーを枠の向きで決めて枠の根の中で回り、
// 枠の向きの親へ戻るキーで親、枠の向きで子へ進むキーで子 (子がなければ枠の後の外の兄弟) へ移る。外の兄弟の並びでは枠を 1 つの席とみなし、
// 席へ入るときは枠の最初の根 (枠の向きの画面の順) を選ぶ (arrowTargetAcross の frames)。
// 何も選んでいないときは、カーソルにいちばん近い見えているノード (カーソルがウィンドウの外ならルート) を選ぶ。
// 名前の入力へ移る先 (Shift+Tab と、移るキーの Enter) は、木の形と文書の順 (書いた順) だけで決める: 親と、同じ親の子の前と後 (端では回らない)。
// 閉じた枝を開くこと、見える所まで図を動かすこと、複数の選択のどのノードから動くかは呼ぶ側が受け持つ (枝を開いたあとは、動き終えたあとの矩形を渡す)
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
// 親を含まない枠の根 (同じ親の子) と、枠の中の向き (外の向きと違う)
export interface SiblingFrame {
    roots: readonly number[];
    direction: Direction;
}

// 向きごとの、親へ戻るキー、子へ進むキー、後の兄弟へ進むキー (残りの 1 つは前の兄弟)
const KEYS: Record<Direction, { parent: ArrowKey; child: ArrowKey; next: ArrowKey }> = {
    LR: { parent: 'ArrowLeft', child: 'ArrowRight', next: 'ArrowDown' },
    TB: { parent: 'ArrowUp', child: 'ArrowDown', next: 'ArrowRight' },
};

// その向きで子へ進むキー (閉じた枝を開くキー)
export function childKeyOf(direction: Direction): ArrowKey {
    return KEYS[direction].child;
}

// 中央の x がこれ以下の差で続く兄弟は、上から下に 1 列に並んでいるとみる (px)
const COLUMN_TOLERANCE = 0.5;

const centerX = (rect: Rect): number => rect.x + rect.width / 2;

// parent の子のうち rects にあるもの (見えているもの) を、兄弟の並ぶ向きの画面の順に並べる。
// LR は上から (上の辺、同じ高さなら左の辺で比べる)。TB は左の列から、列の中は上から。chain でつないだ兄弟は、幅が違っても
// 中央の x がそろって縦に並ぶので、列は中央の x で分ける (左の辺で比べると、幅の広い順に並んでしまう)
function childrenOnScreen(parent: number | null, nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>, direction: Direction): number[] {
    const shown = nodes.flatMap((node) => {
        const rect = node.parent === parent ? rects.get(node.id) : undefined;
        return rect ? [{ id: node.id, rect }] : [];
    });
    if (direction === 'LR') return shown.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x).map((item) => item.id);
    const columns: Array<typeof shown> = [];
    let last = -Infinity;
    for (const item of shown.sort((a, b) => centerX(a.rect) - centerX(b.rect))) {
        const center = centerX(item.rect);
        if (center - last > COLUMN_TOLERANCE) columns.push([]);
        columns[columns.length - 1]?.push(item);
        last = center;
    }
    return columns.flatMap((column) => column.sort((a, b) => a.rect.y - b.rect.y)).map((item) => item.id);
}

// 点から箱までの距離 (箱の中なら 0) と、箱の中心までの距離
function distances(point: Point, rect: Rect): [number, number] {
    const toBox = Math.hypot(Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width)), Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height)));
    const toCenter = Math.hypot(point.x - (rect.x + rect.width / 2), point.y - (rect.y + rect.height / 2));
    return [toBox, toCenter];
}

// 左から右の範囲のノード from から移る先。rects は見えているノードの矩形 (図の領域の左上からの、図の要素の中の px)。移る先がなければ null
export function arrowTarget(key: ArrowKey, from: number, nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>): number | null {
    return arrowTargetIn('LR', key, from, nodes, rects);
}

// direction の範囲にいるノード from から移る先。子と兄弟もその向きで並べる (親が向きの違う枠にいても、親へ戻るキーは親へ進む)。
// frames は親を含まない枠で、兄弟の並びでは 1 つの席になる
export function arrowTargetIn(
    direction: Direction,
    key: ArrowKey,
    from: number,
    nodes: readonly NavigationNode[],
    rects: ReadonlyMap<number, Rect>,
    frames: readonly SiblingFrame[] = [],
): number | null {
    const node = nodes.find((item) => item.id === from);
    if (!node) return null;
    const keys = KEYS[direction];
    if (key === keys.parent) return node.parent;
    if (key === keys.child) return childrenOnScreen(from, nodes, rects, direction)[0] ?? null;
    return siblingSeat(direction, key === keys.next ? 1 : -1, from, node.parent, nodes, rects, frames);
}

// from を根に持つ、親を含まない枠
function frameOf(from: number, frames: readonly SiblingFrame[]): SiblingFrame | undefined {
    return frames.find((frame) => frame.roots.includes(from));
}

// 枠の根を枠の向きの画面の順に並べたもの
function frameRoots(frame: SiblingFrame, parent: number | null, nodes: readonly NavigationNode[], rects: ReadonlyMap<number, Rect>): number[] {
    return childrenOnScreen(parent, nodes, rects, frame.direction).filter((id) => frame.roots.includes(id));
}

// parent の子を direction の画面の順に並べ、親を含まない枠の根は 1 つの席にまとめて、from の席から step 先の席へ移る (端では回る)。
// 枠の席へ入るときは枠の最初の根。席が 1 つ (from の席だけ) なら null
function siblingSeat(
    direction: Direction,
    step: 1 | -1,
    from: number,
    parent: number | null,
    nodes: readonly NavigationNode[],
    rects: ReadonlyMap<number, Rect>,
    frames: readonly SiblingFrame[],
): number | null {
    const seats: Array<number | SiblingFrame> = [];
    for (const id of childrenOnScreen(parent, nodes, rects, direction)) {
        const frame = frameOf(id, frames);
        if (!frame) seats.push(id);
        else if (!seats.includes(frame)) seats.push(frame);
    }
    const index = seats.findIndex((seat) => seat === from || (typeof seat !== 'number' && seat.roots.includes(from)));
    if (index < 0 || seats.length < 2) return null;
    const seat = seats[(index + step + seats.length) % seats.length];
    if (seat === undefined) return null;
    return typeof seat === 'number' ? seat : (frameRoots(seat, parent, nodes, rects)[0] ?? null);
}

// 親を含まない枠 frame の根 from から移る先 (枠を親の範囲とみなす)。兄弟へ移るキーは枠の向きで、枠の根の中で回る。
// 枠の向きの親へ戻るキーで親。枠の向きで子へ進むキーは、子があれば子 (inner の画面の順の最初)、なければ枠の後の外の兄弟 (outer の並びの次の席)
function arrowTargetInFrame(
    frame: SiblingFrame,
    directions: { outer: Direction; inner: Direction },
    key: ArrowKey,
    from: number,
    nodes: readonly NavigationNode[],
    rects: ReadonlyMap<number, Rect>,
    frames: readonly SiblingFrame[],
): number | null {
    const parent = nodes.find((item) => item.id === from)?.parent ?? null;
    const keys = KEYS[frame.direction];
    if (key === keys.parent) return parent;
    if (key === keys.child) return childrenOnScreen(from, nodes, rects, directions.inner)[0] ?? siblingSeat(directions.outer, 1, from, parent, nodes, rects, frames);
    const roots = frameRoots(frame, parent, nodes, rects);
    const index = roots.indexOf(from);
    if (index < 0 || roots.length < 2) return null;
    const step = key === keys.next ? 1 : -1;
    return roots[(index + step + roots.length) % roots.length] ?? null;
}

// ノード from と兄弟が並ぶ向き。outer は親の範囲の向き。親を含まない枠の根どうしは、その枠の向きで並ぶ
export function siblingDirection(outer: Direction, from: number, frames: readonly SiblingFrame[]): Direction {
    return frameOf(from, frames)?.direction ?? outer;
}

// 向きの違う範囲の境目にいるノード from から移る先。outer は from と兄弟が並ぶ向き (親の範囲の向き)、inner は from の子が並ぶ向き。
// 親へ戻るキーと兄弟へ進むキーは outer、子へ進むキーは inner で決める。子へ進むキーは outer の後の兄弟のキーとぶつかるので子が勝ち、
// 後の兄弟は空いたキー (outer なら子へ進んでいたキー) へ移る。子がなくてもキーの役目は変えない。outer と inner が同じなら arrowTargetIn と同じ。
// frames は親を含まない枠で、from が枠の根なら枠を親の範囲とみなして決め、そうでなければ兄弟の並びで枠を 1 つの席にする
export function arrowTargetAcross(
    directions: { outer: Direction; inner: Direction },
    key: ArrowKey,
    from: number,
    nodes: readonly NavigationNode[],
    rects: ReadonlyMap<number, Rect>,
    frames: readonly SiblingFrame[] = [],
): number | null {
    const frame = frameOf(from, frames);
    if (frame) return arrowTargetInFrame(frame, directions, key, from, nodes, rects, frames);
    const { outer, inner } = directions;
    if (outer === inner) return arrowTargetIn(outer, key, from, nodes, rects, frames);
    if (key === KEYS[inner].child) return arrowTargetIn(inner, key, from, nodes, rects, frames);
    const outerKeys = KEYS[outer];
    if (key === outerKeys.child) return arrowTargetIn(outer, outerKeys.next, from, nodes, rects, frames);
    return arrowTargetIn(outer, key, from, nodes, rects, frames);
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
