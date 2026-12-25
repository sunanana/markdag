// 検索の文字の比べ方 (DOM を使わない)。大文字と小文字、全角と半角、濁点の付け方の違いをなくした形に文字を畳み、畳んだ文字の上で探す。
// 畳むと長さが変わる文字があるので、畳んだ文字の 1 単位ごとに元の文字での範囲を持ち、一致した所は元の文字の範囲で返す。
// 畳むのは画面の 1 文字 (書記素) ごとなので、範囲が 1 文字の途中で切れることはない。
import type { TextRange } from '../view/search-port';

export type { TextRange } from '../view/search-port';

// 畳んだ文字と、その 1 単位 (UTF-16) ごとの、元の文字での始まりと終わり。3 つの長さは同じ
export interface FoldedText {
    folded: string;
    starts: number[];
    ends: number[];
}

// 続きが画面で 1 つにまとめられる空白。全角の空白と改行しない空白は、画面でもまとめられないので入れない
const SPACES = /[ \t\n\r]+/g;
const ONLY_SPACES = /^[ \t\n\r]+$/;
// 幅のない文字と、異体字の選択子。画面では見分けられないので、ないものとして比べる
const INVISIBLE = '\u00AD\u200B\u2060\uFEFF\uFE00-\uFE0F';
const INVISIBLE_LETTERS = new RegExp(`[${INVISIBLE}]`, 'g');
const BLANK = new RegExp(`^[\\s${INVISIBLE}]*$`);
const BLANK_EDGES = new RegExp(`^[\\s${INVISIBLE}]+|[\\s${INVISIBLE}]+$`, 'g');
const PLAIN_ASCII = /^[\x20-\x7E]*$/;
// 書記素に分ける機能がない環境で、前の文字と 1 つに数える文字 (結合文字と、半角カナの濁点と半濁点)
const JOINS_PREVIOUS = /^[\p{M}\uFF9E\uFF9F]$/u;

// null は、書記素に分ける機能がない環境
let segmenter: Intl.Segmenter | null | undefined;

function* graphemesOf(text: string): Generator<string> {
    if (segmenter === undefined) segmenter = 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    if (segmenter !== null) {
        for (const { segment } of segmenter.segment(text)) yield segment;
        return;
    }
    let letter = '';
    for (const char of text) {
        if (letter !== '' && !JOINS_PREVIOUS.test(char)) {
            yield letter;
            letter = '';
        }
        letter += char;
    }
    if (letter !== '') yield letter;
}

// 書記素 → 畳んだ文字。文書によらないので、ページの中で使い回す
const foldedLetters = new Map<string, string>();

// 小文字を先に 1 回通すのは ẞ のため (大文字から始めると ß に戻り、ss にならない)
function foldLetter(letter: string): string {
    let folded = foldedLetters.get(letter);
    if (folded === undefined) {
        folded = letter.normalize('NFKC').toLowerCase().toUpperCase().toLowerCase().replaceAll('i\u0307', 'i').replace(INVISIBLE_LETTERS, '').normalize('NFKC');
        foldedLetters.set(letter, folded);
    }
    return folded;
}

// pre は空白と改行をそのまま扱う (pre の中)。省くと、続く空白と改行を空白 1 つにする
export function foldText(text: string, pre = false): FoldedText {
    const starts: number[] = [];
    const ends: number[] = [];
    let folded = '';
    let end = 0;
    let afterSpace = false;
    // 英数字と記号だけなら 1 文字が 1 書記素なので、分ける機能を通さない
    for (const letter of PLAIN_ASCII.test(text) ? text : graphemesOf(text)) {
        const start = end;
        end += letter.length;
        const space = ONLY_SPACES.test(letter);
        if (space && afterSpace && !pre) {
            ends[ends.length - 1] = end;
            continue;
        }
        afterSpace = space;
        const units = space ? ' ' : foldLetter(letter);
        folded += units;
        for (let unit = 0; unit < units.length; unit++) {
            starts.push(start);
            ends.push(end);
        }
    }
    return { folded, starts, ends };
}

// 打った文字。前後の空白を除いて畳む。中の空白はそのまま。畳んで空なら ''
export function foldQuery(text: string): string {
    return foldText(text.replace(BLANK_EDGES, ''), true).folded;
}

// 画面に見える文字が 1 つもないか
export function isBlank(text: string): boolean {
    return BLANK.test(text);
}

// 続く空白、タブ、改行を空白 1 つにする
export function packSpaces(text: string): string {
    return text.replace(SPACES, ' ');
}

// 枠の名前を、SVG の文字と同じ形に詰める (続く空白、タブ、改行を空白 1 つにし、頭と終わりを除く。全角の空白はそのまま)
export function labelText(label: string): string {
    return packSpaces(label).replace(/^ | $/g, '');
}

// query が '' なら空。前から順に、重ならずに探す。広がる文字の中で 2 回一致したときなど、元の範囲が重なるものは 1 つにまとめる
export function findRanges(target: FoldedText, query: string): TextRange[] {
    const ranges: TextRange[] = [];
    if (query === '') return ranges;
    for (let at = target.folded.indexOf(query); at !== -1; at = target.folded.indexOf(query, at + query.length)) {
        const start = target.starts[at] ?? 0;
        const end = target.ends[at + query.length - 1] ?? start;
        const last = ranges.at(-1);
        if (last !== undefined && start < last.end) last.end = Math.max(last.end, end);
        else ranges.push({ start, end });
    }
    return ranges;
}
