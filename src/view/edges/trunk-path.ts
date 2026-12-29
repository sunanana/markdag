// ツリーの線の、色を変える所での分け方と、親の色の側 (幹) の線。計算だけで、DOM に触らない
import { CORNER, partOf, SAME_POINT, type Drawn, type Point, type Range } from './polyline';

// 色を変える所。渡した点の列での線分の番号と、その線分の始まりからの長さ (角を丸める前)
export interface Split {
    segment: number;
    length: number;
}

const apart = (a: Point, b: Point): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

// 線の始まりから、色が変わる所までの長さ。角の手前で変えるときは、丸めた弧の始まりにそろえる
// (線分が短くて半径が縮んだ線でも、弧の途中や、弧の手前に短く残った直線で色が変わらない)
export function changeAt({ points, pieces, length }: Pick<Drawn, 'points' | 'pieces' | 'length'>, split: Split): number {
    let before = 0;
    for (let index = 0; index < split.segment && index + 1 < points.length; index++) before += apart(points[index] as Point, points[index + 1] as Point);
    const [from, to] = [points[split.segment], points[split.segment + 1]];
    const wanted = before + (from && to ? Math.min(apart(from, to), Math.max(0, split.length)) : 0);
    // split は角を丸める前の線で測ってあるので、弧 1 つを半径 2 つ分と数える
    let [sharp, at] = [0, length];
    for (const piece of pieces) {
        if (piece.kind === 'line') {
            if (at === length && wanted <= sharp + piece.length) at = piece.start + Math.max(0, wanted - sharp);
            sharp += piece.length;
            continue;
        }
        const corner = sharp + piece.radius;
        if (corner - wanted <= CORNER + SAME_POINT && wanted - corner < piece.radius - SAME_POINT) return piece.start;
        sharp = corner + piece.radius;
    }
    // 足し算の誤差で、線の長さを超えないようにする
    return Math.min(length, at);
}

export interface TrunkLine {
    drawn: Drawn;
    // 線の始まりから、親の色で描く長さ
    until: number;
    // 描く所を持ち主だけに絞るとき。省いたら、始まりから until まで
    ranges?: readonly Range[];
}

// 幹の d。同じ親から出る線の親の色の側を、1 つの path に並べる。1 つの path の中で重なっても塗りは 1 回なので、
// 薄くしても濃くならない
export function trunkPath(lines: Iterable<TrunkLine>): string {
    return [...lines].map(({ drawn, until, ranges }) => partOf(drawn, ranges ?? [[0, until]])).join('');
}
