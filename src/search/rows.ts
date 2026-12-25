// 一致の一覧の行のデータ (DOM を使わない)。1 件の一致を、名前、どこに一致したかの印、親の道筋、詳細の前後の文に直す。
// 文字は一致した所とほかの所に分けて返し、長い文字は一致の前後だけを切り出す。
import { ancestorsOf, isFolded, type Corpus, type FoldedRun, type Hit, type HitKey, type RunHit } from './find';
import { packSpaces, type TextRange } from './text';

export interface RowPiece {
    text: string;
    hit: boolean;
}

// 詳細、タグ、グループ (枠の名前か、ノードの右の名前)、閉じた枝。この順に並べる
export type RowMark = 'details' | 'tags' | 'group' | 'closed';

export interface ResultRow {
    key: HitKey;
    title: RowPiece[];
    marks: RowMark[];
    // 「開発 › Web」。グループとルートと、ルートの直下は ''
    path: string;
    // 詳細に一致したときだけ
    excerpt: RowPiece[] | null;
    // 詳細の中の一致の数
    detailCount: number;
}

// 切り出す長さ。max は書記素の数で、名前は 1 行、詳細の前後の文は 2 行に収まる目安
const TITLE_MAX = 80;
const EXCERPT = { before: 20, max: 90 };
// 名前の行で、頭から出しても一致した文字が見える幅と、入らないときに一致の前に残す幅 (全角を 1、半角を 0.5 と数える)。
// 図が狭いか、印が 3 つ並ぶ行でも、一致した文字が後ろの「…」に隠れないようにする
const TITLE_WIDTH = { whole: 14, before: 6 };
const PATH_SEPARATOR = ' › ';

export function rowsOf(corpus: Corpus, hits: readonly Hit[], closed: ReadonlySet<number>): ResultRow[] {
    const labels = new Map(corpus.groups.map(({ id, label }) => [id, label]));
    const nameOf = (id: number): string => corpus.nodes[id - 1]?.title ?? '';
    const closedMark = (hit: Hit): RowMark[] => (isFolded(corpus, hit, closed) ? ['closed'] : []);
    return hits.map((hit): ResultRow => {
        if (hit.kind === 'group') {
            const label = labels.get(hit.group);
            const title = label === undefined ? [] : titleOf(label, hit.ranges);
            return { key: hit.key, title, marks: ['group', ...closedMark(hit)], path: '', excerpt: null, detailCount: 0 };
        }
        const node = corpus.nodes[hit.id - 1];
        const [firstDetail] = hit.details;
        const detailRun = firstDetail && node?.details[firstDetail.run];
        return {
            key: hit.key,
            title: node === undefined || node.name.length === 0 ? [{ text: nameOf(hit.id), hit: false }] : titlePieces(node.name, hit.name),
            marks: [...(hit.details.length > 0 ? (['details'] as const) : []), ...(hit.tags.length > 0 ? (['tags'] as const) : []), ...(hit.groups.length > 0 ? (['group'] as const) : []), ...closedMark(hit)],
            path: ancestorsOf(corpus, hit.id).slice(0, -1).reverse().map(nameOf).join(PATH_SEPARATOR),
            excerpt: firstDetail && detailRun ? excerptOf(detailRun, firstDetail.ranges, EXCERPT.before, EXCERPT.max) : null,
            detailCount: hit.details.reduce((count, { ranges }) => count + ranges.length, 0),
        };
    });
}

// 段落の分かれた名前も 1 行に書くので、まとまりを空白 1 つでつなぎ、一致の範囲もつないだ文字の位置にずらす
function titlePieces(runs: readonly FoldedRun[], hits: readonly RunHit[]): RowPiece[] {
    const joined: FoldedRun = { text: '', folded: '', starts: [], ends: [] };
    const ranges: TextRange[] = [];
    runs.forEach((run, index) => {
        if (index > 0) {
            joined.starts.push(joined.text.length);
            joined.ends.push(joined.text.length + 1);
            joined.text += ' ';
            joined.folded += ' ';
        }
        const offset = joined.text.length;
        for (const { start, end } of hits.find((hit) => hit.run === index)?.ranges ?? []) ranges.push({ start: start + offset, end: end + offset });
        for (const start of run.starts) joined.starts.push(start + offset);
        for (const end of run.ends) joined.ends.push(end + offset);
        joined.text += run.text;
        joined.folded += run.folded;
    });
    return titleOf(joined, ranges);
}

// 1 行に書く名前。最初の一致の終わりが頭から入る幅にあれば頭から書き、なければ一致の前に残す幅だけを書く
function titleOf(run: FoldedRun, ranges: readonly TextRange[]): RowPiece[] {
    const letters = lettersOf(run);
    const [hit] = ranges;
    if (!hit) return cutOf(run, letters, ranges, 0, TITLE_MAX);
    const widthOf = (from: number, to: number): number => letters.reduce((sum, { start }) => (start >= from && start < to ? sum + letterWidth(run.text, start) : sum), 0);
    const first = widthOf(0, hit.end) <= TITLE_WIDTH.whole ? 0 : letters.findIndex(({ start }) => widthOf(start, hit.start) <= TITLE_WIDTH.before);
    return cutOf(run, letters, ranges, first, TITLE_MAX);
}

// 一致の前後を切り出す。before は一致の前に残す書記素の数、max は全体の数
export function excerptOf(run: FoldedRun, ranges: readonly TextRange[], before: number, max: number): RowPiece[] {
    const letters = lettersOf(run);
    const hitAt = ranges[0] === undefined ? 0 : letters.findIndex(({ end }) => end > (ranges[0]?.start ?? 0));
    return cutOf(run, letters, ranges, Math.max(0, hitAt - before), max);
}

// first 番目の書記素から max 個を切り出し、切った側に「…」を付ける。頭と終わりの空白は画面に出ないので、数にも文字にも入れない
function cutOf(run: FoldedRun, letters: readonly TextRange[], ranges: readonly TextRange[], first: number, max: number): RowPiece[] {
    const shown = letters.slice(first, first + max);
    const [head, tail] = [shown[0], shown.at(-1)];
    if (head === undefined || tail === undefined) return [];

    const pieces: RowPiece[] = [];
    const push = (text: string, hit: boolean): void => {
        if (text !== '') pieces.push({ text, hit });
    };
    if (first > 0) push('…', false);
    let at = head.start;
    for (const range of ranges) {
        const [start, end] = [Math.max(range.start, at), Math.min(range.end, tail.end)];
        if (start >= end) continue;
        push(packSpaces(run.text.slice(at, start)), false);
        push(packSpaces(run.text.slice(start, end)), true);
        at = end;
    }
    push(packSpaces(run.text.slice(at, tail.end)), false);
    if (first + max < letters.length) push('…', false);
    return pieces;
}

// 画面での幅の目安。ラテン文字など (ハングルより前) と半角カナは 0.5、ほかは 1
function letterWidth(text: string, at: number): number {
    const code = text.codePointAt(at) ?? 0;
    return code < 0x1100 || (code >= 0xff61 && code <= 0xffdc) ? 0.5 : 1;
}

// 画面の 1 文字ごとの範囲。畳んだ文字の単位は書記素の範囲を持っているので、同じ書記素の単位をまとめれば得られる。
// コードの中の続く空白は 1 単位ずつなので、ここで 1 つにまとめる
function lettersOf(run: FoldedRun): TextRange[] {
    const letters: TextRange[] = [];
    // 全角の空白も畳むと空白になるので、元の文字でも見る
    const isSpace = (unit: number): boolean => run.folded[unit] === ' ' && packSpaces(run.text.slice(run.starts[unit], run.ends[unit])) === ' ';
    let afterSpace = true;
    run.starts.forEach((start, unit) => {
        const end = run.ends[unit] ?? start;
        const last = letters.at(-1);
        if (last?.start === start) return;
        const space = isSpace(unit);
        if (!space || !afterSpace) letters.push({ start, end });
        else if (last !== undefined) last.end = end;
        afterSpace = space;
    });
    if (afterSpace) letters.pop();
    return letters;
}
