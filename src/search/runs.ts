// HTML の木を、続けて読める文字のまとまりに切り分ける (DOM の型を使わず、読む木の最小の形を受ける)。
// 太字やリンクで要素が分かれていても 1 つのまとまりにし、段落、項目、表のマスの境目で切る。数式とロゴの中と、属性で隠してある所は読まない
// (スタイルで隠した文字は、頁につながない木からは見分けられないので読む)。差分を出している図の要素では、差分のためだけに足した文字 (消えた文字など) を、ないものとして読む。ふりがなは、もとの文字のまとまりに入れず、別のまとまりにする。
// まとまりは文字のノードごとの位置を持ち、まとまりの中の範囲を、画面で色を付けるときの文字のノードと位置に戻せる。
import { isBlank, type TextRange } from './text';

// 読む木の最小の形。DOM の Node はそのまま渡せる
export interface RunNode {
    readonly nodeType: number; // 1 = 要素、3 = 文字、11 = DocumentFragment
    readonly nodeName: string; // HTML の要素は大文字、svg の中は小文字
    readonly nodeValue: string | null;
    readonly childNodes: ArrayLike<RunNode>;
    readonly classList?: { contains(name: string): boolean };
    hasAttribute?(name: string): boolean;
}

// まとまりの中の、文字のノード 1 つぶん。at はまとまりの文字での始まり、start は文字のノードの中での始まり
// (コードは 1 つの文字のノードが行ごとのまとまりに分かれるので、2 行目からは start が 0 にならない)
export interface RunPiece {
    node: RunNode;
    at: number;
    start: number;
    length: number;
}

// 続けて読める文字のまとまり。text は文字のノードをつないだもの (br は空白 1 つ。piece はない)
export interface TextRun {
    text: string;
    pre: boolean;
    pieces: RunPiece[];
    // 途中で差分の文字を読み飛ばした位置。なければ欄もない
    diffCuts?: number[];
}

// name は .mdag-details を飛ばし、その前後を切る。all は全部を読む
export type RunScope = 'name' | 'all';

const ELEMENT = 1;
const TEXT = 3;
const LINE_BREAK = /\r\n|\r|\n/g;

// 中を読まない要素。前後の文字は続けて読む。RP は、ふりがなを出せないブラウザだけが出すかっこ
const SKIPPED = new Set(['SVG', 'MATH', 'SCRIPT', 'STYLE', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'RP']);
// 入る所と出る所の両方でまとまりを切る要素
const BOUNDARIES = new Set([
    ...['P', 'LI', 'UL', 'OL', 'DL', 'DT', 'DD', 'TD', 'TH', 'TR', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'CAPTION', 'PRE', 'BLOCKQUOTE', 'DIV'],
    ...['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DETAILS', 'SUMMARY', 'HR', 'FIGURE', 'FIGCAPTION', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ADDRESS'],
]);

// 差分のためだけにある要素か。その前後の文字は、続けて読む。同じ目印は原文の HTML にも書けるので、差分を出している図でだけ見る
const isDiffOnly = (node: RunNode): boolean => node.hasAttribute?.('data-diff-only') ?? false;

// 文書の順。ふりがなのまとまりは、もとの文字のまとまりのすぐあとに置く。空白だけのまとまりは返さない
export function runsOf(root: RunNode, scope: RunScope, hasDiff = false): TextRun[] {
    const runs: TextRun[] = [];
    let open: TextRun | null = null;
    // 読んでいる途中のふりがな (1 文字ごとに付いていても、1 つの ruby のものは続けて読む) と、読み終えたもの
    let reading: TextRun | null = null;
    let readings: TextRun[] = [];
    let skippedDiff = false;

    const cut = (): void => {
        for (const run of [open, ...readings]) if (run !== null && !isBlank(run.text)) runs.push(run);
        open = null;
        readings = [];
    };
    const append = (text: string, pre: boolean, node: RunNode | null, start: number): void => {
        if (text === '') return;
        open ??= { text: '', pre, pieces: [] };
        if (node !== null) {
            open.pieces.push({ node, at: open.text.length, start, length: text.length });
            if (skippedDiff && open.text !== '') (open.diffCuts ??= []).push(open.text.length);
            skippedDiff = false;
        }
        open.text += text;
    };
    // コードは行をまたいで一致させない。改行の文字はどちらの行にも入れない
    const appendLines = (text: string, node: RunNode): void => {
        let start = 0;
        for (const { index, 0: lineBreak } of text.matchAll(LINE_BREAK)) {
            append(text.slice(start, index), true, node, start);
            cut();
            start = index + lineBreak.length;
        }
        append(text.slice(start), true, node, start);
    };
    const walk = (parent: RunNode, pre: boolean): void => {
        for (const node of shownChildren(parent)) {
            if (node.nodeType === TEXT) {
                if (pre) appendLines(node.nodeValue ?? '', node);
                else append(node.nodeValue ?? '', false, node, 0);
            } else if (node.nodeType === ELEMENT) {
                walkElement(node, pre);
            }
        }
    };
    const walkElement = (node: RunNode, pre: boolean): void => {
        const name = node.nodeName.toUpperCase();
        const has = (className: string): boolean => node.classList?.contains(className) ?? false;
        if (hasDiff && isDiffOnly(node)) {
            skippedDiff = true;
            return;
        }
        if (has('mdag-math-block') || (scope === 'name' && has('mdag-details'))) {
            cut();
        } else if (SKIPPED.has(name) || has('mdag-icon') || has('mdag-math') || node.hasAttribute?.('hidden')) {
            return;
        } else if (name === 'BR') {
            if (pre) cut();
            else append(' ', false, null, 0);
        } else if (name === 'RUBY') {
            walk(node, pre);
            if (reading !== null) readings.push(reading);
            reading = null;
        } else if (name === 'RT') {
            [open, reading] = [reading, open];
            walk(node, pre);
            [open, reading] = [reading, open];
        } else if (BOUNDARIES.has(name)) {
            cut();
            walk(node, pre || name === 'PRE');
            cut();
        } else {
            walk(node, pre);
        }
    };

    walk(root, root.nodeName.toUpperCase() === 'PRE');
    cut();
    return runs;
}

// 前後に改行の入る塊 (段落、箇条書き、コードの塊、数式の塊など) か
export const isBlock = (node: RunNode): boolean => BOUNDARIES.has(node.nodeName.toUpperCase()) || (node.classList?.contains('mdag-math-block') ?? false);

// 閉じた details は、見出し (最初の summary) だけが画面に出る
function shownChildren(parent: RunNode): RunNode[] {
    const children = Array.from(parent.childNodes);
    if (parent.nodeName.toUpperCase() !== 'DETAILS' || parent.hasAttribute?.('open')) return children;
    return children.filter((node) => node.nodeName.toUpperCase() === 'SUMMARY').slice(0, 1);
}

// まとまりの範囲を、文字のノードと位置に直す。範囲が piece にかからなければ null
export function spanOf(run: TextRun, range: TextRange): { from: RunNode; fromAt: number; to: RunNode; toAt: number } | null {
    const touched = run.pieces.filter((piece) => piece.at < range.end && piece.at + piece.length > range.start);
    const [first, last] = [touched[0], touched.at(-1)];
    if (first === undefined || last === undefined) return null;
    return {
        from: first.node,
        fromAt: first.start + Math.max(0, range.start - first.at),
        to: last.node,
        toAt: last.start + Math.min(last.length, range.end - last.at),
    };
}

// 色を付ける範囲。読まなかった差分の文字をまたぐ所で分け、その文字には色を付けない
export function spansOf(run: TextRun, range: TextRange): Array<NonNullable<ReturnType<typeof spanOf>>> {
    const cuts = run.diffCuts?.filter((at) => at > range.start && at < range.end) ?? [];
    return [range.start, ...cuts].flatMap((start, index) => spanOf(run, { start, end: cuts[index] ?? range.end }) ?? []);
}
