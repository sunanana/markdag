// 何本かの線が同じ所を通るときに、そこを描く 1 本 (持ち主) を決める。ほかの線はそこだけ描かない。
// 線を薄くしたときに、重なった所だけが濃く見えないようにするため。計算だけで、DOM に触らない
import { cornerKey, type Drawn, type Piece, type Range } from './polyline';

export interface Strand {
    key: string;
    drawn: Drawn;
    // 大きいほうが持ち主。同じなら、並びのあとのほう (あとに描く線)
    rank: number;
    // 線の一部だけを受け持つとき (ツリーの線の、親の色の側と子の色の側) の範囲。省いたら全部
    within?: Range;
}

// 1 本の線が描く所
export interface Share {
    ranges: Range[];
    // 線の始めから終わりまで、途切れずに描く
    isWhole: boolean;
}

// 計算の誤差とみなす長さ (px)。これより短い区間は作らない
const SLIVER = 1e-6;
// 破線の最後に足す長さ (px)。ブラウザの測った線の長さが少し長くても、終わりが切れたり、次の繰り返しが見えたりしない
const DASH_REST = 1;

// もう通った所。直線は、縦か横かと位置ごとの区間、弧は角ごとの印
interface Passed {
    lines: Map<number, Range[]>;
    arcs: Set<string>;
}

type LinePiece = Extract<Piece, { kind: 'line' }>;

// 同じ直線の上にある部品に、同じ数を返す (0.01px 刻みの位置の 2 倍に、縦か横かを足す)
const lineKey = ({ axis, at }: LinePiece): number => Math.round(at * 100) * 2 + (axis === 'x' ? 1 : 0);

// low から high までのうち、passed の区間を除いた残り。passed は始まりの順に並んでいて、重なっていない
function without([low, high]: Range, passed: readonly Range[]): Range[] {
    const rest: Range[] = [];
    let from = low;
    for (const [start, end] of passed) {
        if (start >= high) break;
        if (start - from > SLIVER) rest.push([from, start]);
        from = Math.max(from, end);
    }
    if (high - from > SLIVER) rest.push([from, high]);
    return rest;
}

// つながっている区間を 1 つにまとめる
function joined(ranges: Range[]): Range[] {
    const result: Range[] = [];
    for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
        const last = result.at(-1);
        if (last && from - last[1] <= SLIVER) last[1] = Math.max(last[1], to);
        else result.push([from, to]);
    }
    return result;
}

type Passing = Pick<Strand, 'drawn' | 'within'>;

// 部品の中で、線の受け持つ所 (線の始まりからの長さ)。なければ null
function rangeIn({ start, length }: Piece, within: Range | undefined): Range | null {
    const [low, high] = within ? [Math.max(within[0], start), Math.min(within[1], start + length)] : [start, start + length];
    return high - low > SLIVER ? [low, high] : null;
}

const ordered = (a: number, b: number): Range => (a <= b ? [a, b] : [b, a]);
const directionOf = ({ from, to }: LinePiece): number => (to >= from ? 1 : -1);

// 部品の上の、線の始まりからの長さの範囲を、座標の範囲にする
function placesOf(piece: LinePiece, [low, high]: Range): Range {
    const direction = directionOf(piece);
    return ordered(piece.from + direction * (low - piece.start), piece.from + direction * (high - piece.start));
}

// placesOf の逆
function lengthsOf(piece: LinePiece, [low, high]: Range): Range {
    const direction = directionOf(piece);
    return ordered(piece.start + direction * (low - piece.from), piece.start + direction * (high - piece.from));
}

// 線の受け持つ所のうち、まだ通っていない所を、線の始まりからの長さで返す
function freshOf(strand: Passing, passed: Passed): Range[] {
    const fresh: Range[] = [];
    for (const piece of strand.drawn.pieces) {
        const range = rangeIn(piece, strand.within);
        if (!range) continue;
        if (piece.kind === 'arc') {
            if (!passed.arcs.has(cornerKey(piece.corner, piece.enter, piece.leave))) fresh.push(range);
            continue;
        }
        const ranges = passed.lines.get(lineKey(piece));
        if (ranges) for (const rest of without(placesOf(piece, range), ranges)) fresh.push(lengthsOf(piece, rest));
        else fresh.push(range);
    }
    return joined(fresh);
}

// 調べる線の通る直線と、角の x。ここにない所を通る線は、重ならない
interface Tracks {
    lines: Set<number>;
    corners: Set<number>;
}

// tracks を渡すと、そこに重なりうる部品だけを通る
function pass(strand: Passing, passed: Passed, tracks?: Tracks): void {
    for (const piece of strand.drawn.pieces) {
        if (piece.kind === 'arc') {
            if (tracks && !tracks.corners.has(piece.corner[0])) continue;
            if (rangeIn(piece, strand.within)) passed.arcs.add(cornerKey(piece.corner, piece.enter, piece.leave));
            continue;
        }
        const key = lineKey(piece);
        if (tracks && !tracks.lines.has(key)) continue;
        const range = rangeIn(piece, strand.within);
        if (!range) continue;
        const ranges = passed.lines.get(key);
        passed.lines.set(key, ranges ? joined([...ranges, placesOf(piece, range)]) : [placesOf(piece, range)]);
    }
}

const isAll = ([only, ...more]: readonly Range[], length: number): boolean => only !== undefined && more.length === 0 && only[0] <= SLIVER && only[1] >= length - SLIVER;
const nothingPassed = (): Passed => ({ lines: new Map(), arcs: new Set() });

// strands は描く順。線ごとに描く所を返す。どの所も、そこを通る線のうち 1 本だけが描く
export function sharesOf(strands: readonly Strand[]): Map<string, Share> {
    const passed = nothingPassed();
    const shares = new Map<string, Share>();
    const order = strands.map((strand, index) => ({ strand, index })).sort((a, b) => b.strand.rank - a.strand.rank || b.index - a.index);
    for (const { strand } of order) {
        const ranges = freshOf(strand, passed);
        const { length } = strand.drawn;
        shares.set(strand.key, {
            ranges,
            isWhole: isAll(ranges, length),
        });
        pass(strand, passed);
    }
    return shares;
}

// 前の線から順に、まだ通っていない所。covered の線が通る所は、どの線のものにもしない
export function firstRanges(strands: readonly Passing[], covered: Iterable<Passing>): Range[][] {
    const passed = nothingPassed();
    const tracks: Tracks = { lines: new Set(), corners: new Set() };
    for (const { drawn } of strands) for (const piece of drawn.pieces) if (piece.kind === 'arc') tracks.corners.add(piece.corner[0]);
        else tracks.lines.add(lineKey(piece));
    for (const strand of covered) pass(strand, passed, tracks);
    return strands.map((strand) => {
        const ranges = freshOf(strand, passed);
        pass(strand, passed);
        return ranges;
    });
}

// strands のうち、targets のどれかと同じ所を通る線のキー (targets 自身も、入っていれば返る)
export function touching(strands: Iterable<Passing & Pick<Strand, 'key'>>, targets: Iterable<Passing>): Set<string> {
    const passed = nothingPassed();
    for (const target of targets) pass(target, passed);
    const isPassed = (piece: Piece, within: Range | undefined): boolean => {
        if (piece.kind === 'arc' && passed.arcs.size === 0) return false;
        const ranges = piece.kind === 'line' ? passed.lines.get(lineKey(piece)) : undefined;
        if (piece.kind === 'line' && !ranges) return false;
        const range = rangeIn(piece, within);
        if (!range) return false;
        if (piece.kind === 'arc') return passed.arcs.has(cornerKey(piece.corner, piece.enter, piece.leave));
        const [low, high] = placesOf(piece, range);
        return ranges?.some(([start, end]) => Math.min(high, end) - Math.max(low, start) > SLIVER) ?? false;
    };
    const found = new Set<string>();
    for (const { key, drawn, within } of strands) if (drawn.pieces.some((piece) => isPassed(piece, within))) found.add(key);
    return found;
}

// その線だけが通る所。持ち主かどうかには関係しない
export function aloneOf(key: string, strands: Iterable<Passing & Pick<Strand, 'key'>>): Range[] {
    const passed = nothingPassed();
    let own: Passing | undefined;
    for (const strand of strands) {
        if (strand.key === key) own = strand;
        else pass(strand, passed);
    }
    return own ? freshOf(own, passed) : [];
}

const written = (length: number): string => String(Math.round(length * 1000) / 1000);

// ranges の所だけを見せる stroke-dasharray。全部を見せるときは null (属性を付けない)
export function dashOf({ ranges }: Pick<Share, 'ranges'>, { length }: Pick<Drawn, 'length'>): string | null {
    if (length === 0 || isAll(ranges, length)) return null;
    if (ranges.length === 0) return `0 ${written(length + DASH_REST)}`;
    const dashes: number[] = [];
    let end = 0;
    for (const [from, to] of ranges) {
        // 破線は「見せる長さ」から始まるので、始めを隠すときは長さ 0 を置く
        if (from > SLIVER) dashes.push(...(dashes.length === 0 ? [0, from] : [from - end]));
        dashes.push(to - from);
        end = to;
    }
    if (end >= length - SLIVER) dashes[dashes.length - 1] = (dashes.at(-1) as number) + DASH_REST;
    else dashes.push(length - end + DASH_REST);
    return dashes.map(written).join(' ');
}
