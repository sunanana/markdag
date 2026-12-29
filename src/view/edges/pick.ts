// 点にいちばん近い線を選ぶ。計算だけで、DOM に触らない
import type { Drawn, Piece, Point } from './polyline';

// この差 (px) までは同じ近さとみなし、あとに描いた線を選ぶ
const SAME_DISTANCE = 0.5;

function toSegment([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
    const [dx, dy] = [bx - ax, by - ay];
    const squared = dx * dx + dy * dy;
    const ratio = squared === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / squared));
    return Math.hypot(x - (ax + dx * ratio), y - (ay + dy * ratio));
}

// 弧は、角の点を通る折れ線とみなす。同じ角をまっすぐ通る線と比べたときに、弧の丸みの分で遠くならない
function toPiece(point: Point, piece: Piece): number {
    if (piece.kind === 'arc') return Math.min(toSegment(point, piece.enter, piece.corner), toSegment(point, piece.corner, piece.leave));
    return piece.axis === 'x' ? toSegment(point, [piece.at, piece.from], [piece.at, piece.to]) : toSegment(point, [piece.from, piece.at], [piece.to, piece.at]);
}

export const distanceTo = (point: Point, { pieces }: Pick<Drawn, 'pieces'>): number => Math.min(Infinity, ...pieces.map((piece) => toPiece(point, piece)));

// lines は描いた順。reach より遠い線は選ばない
export function nearestLine(point: Point, lines: Iterable<{ key: string; drawn: Drawn }>, reach: number): string | null {
    const [x, y] = point;
    const near: Array<{ key: string; distance: number }> = [];
    for (const { key, drawn } of lines) {
        const { box } = drawn;
        if (x < box.x - reach || x > box.x + box.width + reach || y < box.y - reach || y > box.y + box.height + reach) continue;
        const distance = distanceTo(point, drawn);
        if (distance <= reach) near.push({ key, distance });
    }
    const nearest = Math.min(...near.map(({ distance }) => distance));
    return near.filter(({ distance }) => distance - nearest < SAME_DISTANCE).at(-1)?.key ?? null;
}
