// 検索の文字の比べ方のうち、文字を畳む、打った文字を整える、枠の名前を詰める、一致の範囲を元の文字の位置で返す、を確かめる。
// 期待は要件から導く: 大文字と小文字、全角と半角、半角カナの濁点、結合文字の濁点を区別しない。ひらがなとカタカナ、濁点の有無は区別する。
// 範囲は元の文字の UTF-16 の位置で [始まり, 終わり)。画面の 1 文字 (書記素) の途中では切れない
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findRanges, foldQuery, foldText, labelText, type FoldedText, type TextRange } from '../src/search/text';
import { seededInts } from './search-dom';

type Pair = [start: number, end: number];

const pairsOf = (ranges: readonly TextRange[]): Pair[] => ranges.map(({ start, end }) => [start, end]);
const search = (text: string, typed: string, pre?: boolean): Pair[] => pairsOf(findRanges(foldText(text, pre), foldQuery(typed)));

// 畳んだ文字の 1 単位ごとに、元の文字の範囲が 1 つ付いていること
function expectAligned(target: FoldedText, text: string): void {
    expect(target.starts).toHaveLength(target.folded.length);
    expect(target.ends).toHaveLength(target.folded.length);
    target.starts.forEach((start, unit) => {
        const end = target.ends[unit] ?? -1;
        expect(start).toBeGreaterThanOrEqual(target.starts[unit - 1] ?? 0);
        expect(end).toBeGreaterThan(start);
        expect(end).toBeLessThanOrEqual(text.length);
    });
}

describe('打った文字と一致する範囲', () => {
    it.each<[string, string, string, Pair[]]>([
        ['全角と大文字', 'ＡＰＩ の設計', 'api', [[0, 3]]],
        ['打つ側が全角', 'API の設計', 'ａｐｉ', [[0, 3]]],
        ['半角カナの濁点は 2 文字で 1 つ', 'ｶﾞｲﾄﾞ', 'ガイド', [[0, 5]]],
        ['打つ側が半角カナ', 'ガイド', 'ｶﾞｲﾄﾞ', [[0, 3]]],
        ['結合文字の濁点', 'カ\u3099イト\u3099', 'ガイド', [[0, 5]]],
        ['濁点の有無は区別する (半角カナ)', 'ｶﾞｲﾄﾞ', 'カ', []],
        ['濁点の有無は区別する (全角)', 'ガイド', 'カイド', []],
        ['半濁点。途中で終わる一致', 'ﾊﾟｲﾌﾟ', 'ﾊﾟｲ', [[0, 3]]],
        ['ひらがなとカタカナは区別する', 'かき', 'カキ', []],
        ['1 文字が 4 文字に広がる', '㍿決済', '株式会社', [[0, 1]]],
        ['広がった途中に一致', '㍿決済', '式', [[0, 1]]],
        ['広がった文字と隣をまたぐ', '㍿決済', '社決', [[0, 2]]],
        ['隣り合うだけの範囲はまとめない', '㍿㍿', '会', [[0, 1], [1, 2]]],
        ['打つ側が広がる', '株式会社', '㍿', [[0, 4]]],
        ['小文字で長さが変わる', 'İstanbul', 'istanbul', [[0, 8]]],
        ['長さが変わる文字の後ろの位置がずれない', 'İİx', 'ix', [[1, 3]]],
        ['ß と ss', 'Straße', 'STRASSE', [[0, 6]]],
        ['ß の中の 2 つは 1 つにまとめる', 'Straße', 's', [[0, 1], [4, 5]]],
        ['大文字の ß', 'ẞ', 'ss', [[0, 1]]],
        ['語末の ς', 'ΟΔΟΣ', 'οδος', [[0, 4]]],
        ['サロゲートペア', '😀😀', '😀', [[0, 2], [2, 4]]],
        ['サロゲートペアの後ろ', '𠮷野家', '野家', [[2, 4]]],
        ['肌の色つきの絵文字は全体', 'a👍🏽b', '👍', [[1, 5]]],
        ['つないだ絵文字は全体', 'a👨‍👩‍👧b', '👩', [[1, 9]]],
        ['異体字の選択子を無視', '❤', '❤\uFE0F', [[0, 1]]],
        ['見えない文字を無視', '決\u00AD済', '決済', [[0, 3]]],
        ['続く空白と改行は空白 1 つ (U18)', 'a \n  b', 'a b', [[0, 6]]],
        ['打った文字の中の空白 2 つは、画面の空白 1 つと一致しない', 'a  b', 'a  b', []],
        ['全角の空白', 'a\u3000b', 'a b', [[0, 3]]],
        ['打った文字の前後の空白は除く', '決済', '\u3000決済 ', [[0, 2]]],
        ['空白だけを打っても一致しない', '決済', '   ', []],
        ['重ならずに探す', 'aaaa', 'aa', [[0, 2], [2, 4]]],
        ['囲み数字', '①②', '12', [[0, 2]]],
        ['付いた印は区別する', 'é', 'e', []],
        ['正規表現として読まない', 'a.c', '.', [[1, 2]]],
    ])('%s: %j を %j で探す', (_what, text, typed, expected) => {
        expect(search(text, typed)).toEqual(expected);
        expectAligned(foldText(text), text);
    });

    it('コードの中では続く空白を 1 つずつ数えるので、空白 2 つを打つと一致する', () => {
        expect(search('a  b', 'a  b', true)).toEqual([[0, 4]]);
        expect(search('a  b', 'a b', true)).toEqual([]);
        expectAligned(foldText('a  b', true), 'a  b');
    });

    it.each<[string, string, string, Pair[]]>([
        ['空の文字', '', '決済', []],
        ['改行だけの文字', '\n\n', '決済', []],
        ['1 文字', '決', '決', [[0, 1]]],
        ['打った文字のほうが長い', '決済', '決済画面', []],
        ['文字の終わりで終わる', 'この決済', '決済', [[2, 4]]],
        ['半角カナの濁点で終わる', '決済ｻｰﾋﾞ', 'サービ', [[2, 6]]],
        ['前後の空白と改行は範囲に入らない', ' \n決済\n ', '決済', [[2, 4]]],
        ['同じ文字の繰り返しの余りは一致しない', 'あああ', 'ああ', [[0, 2]]],
        ['重なる一致は前のものだけ', 'ababab', 'abab', [[0, 4]]],
        ['範囲が一部だけ重なる一致は 1 つにまとめる', 'ßßß', 'sss', [[0, 3]]],
        ['広がる文字どうしをまたぐ一致は両方の文字', '㍿㍿', '社株', [[0, 2]]],
        ['合字の全体', 'ﬁle', 'FILE', [[0, 3]]],
        ['合字の途中から隣まで', 'ﬁle', 'il', [[0, 2]]],
        ['合字の隣だけ', 'ﬁle', 'le', [[1, 3]]],
        ['肌の色つきの絵文字の前', 'a👍🏽b', 'a', [[0, 1]]],
        ['肌の色つきの絵文字の後ろ', 'a👍🏽b', 'b', [[5, 6]]],
        ['つないだ絵文字の後ろ', '👨‍👩‍👧決済', '決済', [[8, 10]]],
        ['つないだ絵文字の前', '決済👨‍👩‍👧', '済', [[1, 2]]],
        ['国旗は 2 つで 1 文字。隣の国旗には一致しない', '🇯🇵🇺🇸', '🇺🇸', [[4, 8]]],
        ['異体字の選択子つきの文字は選択子も範囲に入る', '❤\uFE0F済', '❤', [[0, 2]]],
        ['結合文字の印を、1 文字にまとまった形で探す', 'cafe\u0301', 'café', [[0, 5]]],
        ['1 文字にまとまった形を、結合文字の印で探す', 'café', 'cafe\u0301', [[0, 4]]],
        ['結合文字の印は、付いていない文字と区別する', 'cafe\u0301', 'cafe', []],
        ['ひらがなの濁点の有無も区別する', 'がき', 'か', []],
        ['全角の記号', '（決済）', '(決済)', [[0, 4]]],
        ['タブは空白 1 つ', 'a\tb', 'a b', [[0, 3]]],
        ['打った文字のタブも空白 1 つ', 'a b', 'a\tb', [[0, 3]]],
        ['CR と LF の改行は空白 1 つ', 'a\r\nb', 'a b', [[0, 4]]],
        ['改行しない空白', 'a\u00A0b', 'a b', [[0, 3]]],
        ['全角の空白は続いてもまとめない', 'a\u3000\u3000b', 'a b', []],
        ['続く全角の空白は、同じ数の空白で一致する', 'a\u3000\u3000b', 'a  b', [[0, 4]]],
    ])('%s: %j を %j で探す', (_what, text, typed, expected) => {
        expect(search(text, typed)).toEqual(expected);
        expectAligned(foldText(text), text);
    });

    it.each(['(', ')', '[', '\\', '*', '+', '?', '^', '$', '|', '{'])('正規表現の記号 %s は、その文字だけに一致する', (symbol) => {
        expect(search(`a${symbol}b`, symbol)).toEqual([[1, 2]]);
        expect(search('ab', symbol)).toEqual([]);
    });

    it.each([
        ['ソフトハイフン', '\u00AD'],
        ['幅のない空白', '\u200B'],
        ['単語をつなぐ印', '\u2060'],
        ['BOM', '\uFEFF'],
        ['異体字の選択子の最初', '\uFE00'],
        ['異体字の選択子の最後', '\uFE0F'],
    ])('見えない文字 (%s) は、図の側にあっても打った側にあっても無視する', (_name, invisible) => {
        expect(search(`決${invisible}済`, '決済')).toEqual([[0, 3]]);
        expect(search('決済', `決${invisible}済`)).toEqual([[0, 2]]);
    });

    it('打った文字が空なら、どの文字とも一致しない', () => {
        expect(findRanges(foldText('決済'), '')).toEqual([]);
        expect(findRanges(foldText(''), '')).toEqual([]);
    });
});

describe('文字を畳む', () => {
    it.each<[string, string, boolean, FoldedText]>([
        ['空の文字', '', false, { folded: '', starts: [], ends: [] }],
        ['1 単位ずつの文字', 'Ab', false, { folded: 'ab', starts: [0, 1], ends: [1, 2] }],
        ['広がる文字は、どの単位も元の 1 文字を指す', '㍿a', false, { folded: '株式会社a', starts: [0, 0, 0, 0, 1], ends: [1, 1, 1, 1, 2] }],
        ['半角カナと濁点は、1 単位で元の 2 文字を指す', 'ｶﾞa', false, { folded: 'ガa', starts: [0, 2], ends: [2, 3] }],
        ['続く空白と改行は、1 つの空白で続きの全部を指す', 'a \n\tb', false, { folded: 'a b', starts: [0, 1, 4], ends: [1, 4, 5] }],
        ['改行だけ', '\n\n', false, { folded: ' ', starts: [0], ends: [2] }],
        ['コードの中の空白は 1 つずつ', 'a \tb', true, { folded: 'a  b', starts: [0, 1, 2, 3], ends: [1, 2, 3, 4] }],
        ['見えない文字は単位を持たない', 'a\u200Bb', false, { folded: 'ab', starts: [0, 2], ends: [1, 3] }],
    ])('%s: %j', (_what, text, pre, expected) => {
        const { folded, starts, ends } = foldText(text, pre);
        expect({ folded, starts, ends }).toEqual(expected);
    });

    it('英数字と記号だけの文字も、ほかの文字が混ざるときと同じ結果になる', () => {
        const int = seededInts(20261224);
        for (let round = 0; round < 200; round++) {
            const ascii = Array.from({ length: int(12) }, () => (int(3) === 0 ? ' ' : String.fromCharCode(0x20 + int(0x5f)))).join('');
            for (const pre of [false, true]) {
                const alone = foldText(ascii, pre);
                const mixed = foldText(`${ascii}決`, pre);
                expect(`${alone.folded}決`, JSON.stringify(ascii)).toBe(mixed.folded);
                expect([...alone.starts, ascii.length], JSON.stringify(ascii)).toEqual(mixed.starts);
                expect([...alone.ends, ascii.length + 1], JSON.stringify(ascii)).toEqual(mixed.ends);
            }
        }
    });
});

describe('打った文字を整える', () => {
    it.each<[string, string, string]>([
        ['空', '', ''],
        ['半角の空白だけ', '   ', ''],
        ['全角の空白だけ', '\u3000\u3000', ''],
        ['改行だけ', '\n', ''],
        ['見えない文字だけ', '\u200B', ''],
        ['前後の空白を除いて畳む', '\u3000 ＡＰＩ ', 'api'],
        ['中の空白はそのままの数', 'a  b', 'a  b'],
        ['中の全角の空白は半角の空白', '決済\u3000画面', '決済 画面'],
        ['半角カナと濁点', 'ｶﾞｲﾄﾞ', 'ガイド'],
    ])('%s: %j', (_what, typed, expected) => {
        expect(foldQuery(typed)).toBe(expected);
    });
});

describe('枠の名前を詰める', () => {
    it.each<[string, string, string, Pair[]]>([
        ['決済  画面', '画面', '決済 画面', [[3, 5]]],
        [' 決済', '決済', '決済', [[0, 2]]],
        ['決済\n画面 ', '済 画', '決済 画面', [[1, 4]]],
        ['決済\u3000画面', '画面', '決済\u3000画面', [[3, 5]]],
    ])('%j を %j で探すと、詰めた文字 %j の位置で返す', (label, typed, packed, expected) => {
        expect(labelText(label)).toBe(packed);
        expect(search(labelText(label), typed)).toEqual(expected);
    });

    it.each<[string, string, string]>([
        ['空', '', ''],
        ['空白と改行だけ', ' \n\t ', ''],
        ['空白、タブ、改行が混ざった続き', '決済 \t\r\n 画面', '決済 画面'],
        ['頭と終わりの両方', '\n\n決済\t ', '決済'],
        ['全角の空白は頭でも続きでも残す', '\u3000決済\u3000\u3000画面', '\u3000決済\u3000\u3000画面'],
        ['大文字と全角は変えない', 'ＡＰＩ Web', 'ＡＰＩ Web'],
    ])('%s: %j', (_what, label, packed) => {
        expect(labelText(label)).toBe(packed);
    });
});

describe('書記素に分ける機能がない環境 (U40)', () => {
    let fallback: typeof import('../src/search/text');
    const saved = Object.getOwnPropertyDescriptor(Intl, 'Segmenter');

    beforeAll(async () => {
        // 分ける道具を読み込みのときに作る実装でも、使うときに作る実装でも、機能がない状態で動かす
        Reflect.deleteProperty(Intl, 'Segmenter');
        vi.resetModules();
        fallback = await import('../src/search/text');
    });
    afterAll(() => {
        if (saved !== undefined) Object.defineProperty(Intl, 'Segmenter', saved);
        vi.resetModules();
    });

    it.each<[string, string, string, Pair[]]>([
        ['全角と大文字', 'ＡＰＩ の設計', 'api', [[0, 3]]],
        ['半角カナの濁点', 'ｶﾞｲﾄﾞ', 'ガイド', [[0, 5]]],
        ['半角カナの濁点の有無', 'ｶﾞｲﾄﾞ', 'カ', []],
        ['半濁点。途中で終わる一致', 'ﾊﾟｲﾌﾟ', 'ﾊﾟｲ', [[0, 3]]],
        ['結合文字の濁点', 'カ\u3099イト\u3099', 'ガイド', [[0, 5]]],
        ['結合文字の印は区別する', 'e\u0301', 'e', []],
        ['広がる文字', '㍿決済', '社決', [[0, 2]]],
        ['サロゲートペアの途中で切れない', '😀😀', '😀', [[0, 2], [2, 4]]],
        ['サロゲートペアの後ろ', '𠮷野家', '野家', [[2, 4]]],
        ['異体字の選択子', '❤\uFE0F済', '❤', [[0, 2]]],
        ['続く空白と改行', 'a \n  b', 'a b', [[0, 6]]],
    ])('%s: %j を %j で探す', (_what, text, typed, expected) => {
        expect('Segmenter' in Intl).toBe(false);
        const target = fallback.foldText(text);
        expect(pairsOf(fallback.findRanges(target, fallback.foldQuery(typed)))).toEqual(expected);
        expectAligned(target, text);
    });
});

describe('でたらめな文字 (種を固定した乱数)', () => {
    const COLLAPSIBLE = new Set([' ', '\n', '\t']);
    // 結合文字と濁点だけの部品は、前に来た文字と 1 つの書記素になる
    const PARTS = [
        ...['あ', 'か', 'が', 'ん', 'ア', 'カ', 'ガ', 'パ', '決', '済'],
        ...['ｶ', 'ﾊ', 'ｲ', 'ｰ', 'ﾞ', 'ﾟ', 'ｶﾞ', 'ﾊﾟ', '\u3099', '\u309A', '\u0301'],
        ...['😀', '👍🏽', '👨‍👩‍👧', '🇯🇵', '❤\uFE0F', '𠮷'],
        ...['Ａ', 'ｐ', '１', 'A', 'p', 'e', '1', '.', '(', '㍿', '㌔', '①', 'ﬁ', 'ß', 'İ', 'Σ'],
        ...[' ', ' ', '\n', '\t', '\u3000', '\u00A0'],
    ];
    const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
    const bordersOf = (text: string): number[] => [...Array.from(segmenter.segment(text), ({ index }) => index), text.length];

    function randomText(int: (max: number) => number, pre: boolean): string {
        const parts: string[] = [];
        for (let left = int(14); left > 0; left--) {
            const part = PARTS[int(PARTS.length)] ?? '';
            // 続く空白は画面で 1 つになり、2 つ打つと一致しないのが正しい。文字の一部をそのまま打てるように、コードの中のほかでは続けない
            if (!pre && COLLAPSIBLE.has(part) && COLLAPSIBLE.has(parts.at(-1) ?? '')) continue;
            parts.push(part);
        }
        return parts.join('');
    }

    it.each([
        ['ふつうの文字', false, 1],
        ['コードの中', true, 2],
    ])('%s: 範囲は文字の中に収まり、並びは前から順で重ならず、書記素の境目で切った一部を打つと必ず一致する', (_what, pre, seed) => {
        const int = seededInts(seed);
        let searched = 0;
        for (let round = 0; round < 3000; round++) {
            const text = randomText(int, pre);
            const target = foldText(text, pre);
            expectAligned(target, text);

            const borders = bordersOf(text);
            const cuts = [int(borders.length), int(borders.length)].sort((a, b) => a - b);
            const typed = text.slice(borders[cuts[0] ?? 0], borders[cuts[1] ?? 0]);
            const query = foldQuery(typed);
            const ranges = findRanges(target, query);
            const about = `${JSON.stringify(text)} を ${JSON.stringify(typed)} で探す`;
            if (typed.trim() === '') {
                expect(ranges, about).toEqual([]);
                continue;
            }
            searched++;
            expect(ranges.length, about).toBeGreaterThan(0);
            let last = 0;
            for (const { start, end } of ranges) {
                expect(start, about).toBeGreaterThanOrEqual(last);
                expect(end, about).toBeGreaterThan(start);
                expect(borders, about).toContain(start);
                expect(borders, about).toContain(end);
                expect(foldText(text.slice(start, end), pre).folded, about).toContain(query);
                last = end;
            }
        }
        // 空の一部ばかりを試していないこと
        expect(searched).toBeGreaterThan(1500);
    });
});
