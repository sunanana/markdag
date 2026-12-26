// 今の一致を見える所に入れるための計算 (画面に触れない)。矩形はどれも、図の領域の左上からの、図の要素の中の px。
// 空いている所は、検索バーの左の縦長と、検索バーの下の横長の 2 つとみなす。動かすのは、全体が見えていないときに最短の分だけにする。
import type { Rect } from '../layout/layout';

export interface Area {
    width: number;
    height: number;
    // 避ける左の幅 (左の辺に置いた部品)。なければ 0
    left: number;
    bar: Rect | null;
}

export interface Offset {
    x: number;
    y: number;
}

// 動かしたあとに空ける、空きの辺からの余白
const MOVE_MARGIN = 24;
// 図の倍率を掛けた大きさがこれより小さい文字は読めないとみなす (図の要素の中の px)
export const READABLE_SIZE = 11;
// 読めない文字を、この大きさまで拡大する
const ENLARGED_SIZE = 16;
const MIN_POPOVER_HEIGHT = 80;

// 全体がもう見えているか (余白は見ない)
export function isClear(rects: readonly Rect[], { width, height, left, bar }: Area): boolean {
    return rects.every((rect) => {
        const right = rect.x + rect.width;
        const bottom = rect.y + rect.height;
        if (rect.x < left || rect.y < 0 || right > width || bottom > height) return false;
        return bar === null || right <= bar.x || rect.x >= bar.x + bar.width || bottom <= bar.y || rect.y >= bar.y + bar.height;
    });
}

// 候補を大きい順に受け、空きに入る最初のものを入れる最短の移動。どれも入らなければ、最後の候補を広いほうの空きの左上にそろえる
export function moveInto(candidates: readonly Rect[], area: Area): Offset {
    const frees = freeAreas(area);
    for (const rect of candidates) {
        const moves = frees.flatMap((free) => {
            const room = inset(free);
            return rect.width > room.width || rect.height > room.height ? [] : [{ x: shift(rect.x, rect.width, room.x, room.width), y: shift(rect.y, rect.height, room.y, room.height) }];
        });
        const [first, ...others] = moves;
        if (first !== undefined) return others.reduce((best, move) => (distance(move) < distance(best) ? move : best), first);
    }
    const last = candidates.at(-1);
    if (last === undefined) return { x: 0, y: 0 };
    const room = inset(frees.reduce(larger));
    // 空きが小さくて図の外へ出るときは、図の中に収まる所まで戻す
    return { x: within(room.x, last.width, area.width) - last.x, y: within(room.y, last.height, area.height) - last.y };
}

// 倍率 k で文字が小さすぎれば、楽に読める倍率。1 より大きい倍率へは上げず、今の倍率より下げることもない
export function readableScale(k: number, fontSize: number): number {
    return fontSize * k < READABLE_SIZE ? Math.max(k, Math.min(1, ENLARGED_SIZE / fontSize)) : k;
}

// 吹き出しの高さの上限。箱と、その名前 (content) のすぐ下に置いた吹き出しが、一緒に空きに入る高さ。scale は吹き出しの倍率
export function popoverRoom(area: Area, box: Rect, content: Rect, popoverWidth: number, scale: number): number {
    const frees = freeAreas(area);
    const [first, ...others] = frees.filter((free) => popoverWidth <= inset(free).width);
    const free = first === undefined ? frees.reduce(larger) : others.reduce((best, other) => (other.height > best.height ? other : best), first);
    const above = Math.max(box.y + box.height, content.y + content.height + 2 * scale) - box.y;
    return Math.max(MIN_POPOVER_HEIGHT, inset(free).height - above);
}

function freeAreas({ width, height, left, bar }: Area): Rect[] {
    if (bar === null) return [{ x: left, y: 0, width: width - left, height }];
    const below = bar.y + bar.height;
    return [
        { x: left, y: 0, width: bar.x - left, height },
        { x: left, y: below, width: width - left, height: height - below },
    ];
}

const inset = ({ x, y, width, height }: Rect): Rect => ({ x: x + MOVE_MARGIN, y: y + MOVE_MARGIN, width: width - 2 * MOVE_MARGIN, height: height - 2 * MOVE_MARGIN });

const larger = (a: Rect, b: Rect): Rect => (b.width * b.height > a.width * a.height ? b : a);

const distance = ({ x, y }: Offset): number => Math.hypot(x, y);

function shift(start: number, size: number, from: number, extent: number): number {
    if (start < from) return from - start;
    return Math.min(0, from + extent - start - size);
}

const within = (start: number, size: number, extent: number): number => Math.max(0, Math.min(start, extent - size));
