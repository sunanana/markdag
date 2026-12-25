// 検索が読む文字を、HTML の木から「続けて読める文字のまとまり」に切り分ける所を確かめる。
// 期待は要件から導く: 太字やリンクで要素が分かれていても続けて読み、段落、項目、表のマスの境目はまたがない。
// 数式とロゴの中、コメントは読まない。改行をまたぐ文字は、段落の中では続け、コードの中では切る
import { describe, expect, it } from 'vitest';
import { runsOf, spanOf, type RunNode, type RunScope, type TextRun } from '../src/search/runs';
import { findRanges, foldQuery, foldText } from '../src/search/text';
import { comment, el, foreign, fragment, text } from './search-dom';

const textsOf = (root: RunNode, scope: RunScope): string[] => runsOf(root, scope).map((run) => run.text);
const only = (root: RunNode, scope: RunScope): TextRun => {
    const runs = runsOf(root, scope);
    expect(runs).toHaveLength(1);
    return runs[0]!;
};

describe('文字のまとまり', () => {
    it('太字で要素が分かれていても 1 つのまとまりで、文字のノードごとの始まりを持つ', () => {
        const [first, bold, last] = [text('決'), text('済サ'), text('ービス')];
        const run = only(fragment(first, el('strong', {}, bold), last), 'name');
        expect(run.text).toBe('決済サービス');
        expect(run.pre).toBe(false);
        expect(run.pieces).toHaveLength(3);
        expect(run.pieces.map(({ at, length }) => [at, length])).toEqual([[0, 1], [1, 2], [3, 3]]);
        expect(run.pieces.map(({ node }) => node)).toEqual([first, bold, last]);
    });

    it.each<[string, RunNode, RunScope, string[]]>([
        ['段落の境目', fragment(el('p', {}, '前'), el('p', {}, '後')), 'all', ['前', '後']],
        ['表のマスの境目', el('table', {}, el('tr', {}, el('td', {}, 'A'), el('td', {}, 'B'))), 'all', ['A', 'B']],
        ['項目の境目', el('ul', {}, el('li', {}, '一'), el('li', {}, '二')), 'all', ['一', '二']],
        ['名前では詳細を飛ばし、その前後を切る', fragment('名前', el('div', { class: 'mdag-details' }, '詳細'), '続き'), 'name', ['名前', '続き']],
        ['全部を読むときは詳細も読む', fragment('名前', el('div', { class: 'mdag-details' }, '詳細'), '続き'), 'all', ['名前', '詳細', '続き']],
        ['ロゴは飛ばすが、前後は続けて読む', fragment('前', el('span', { class: 'mdag-icon' }, foreign('svg', {}, foreign('title', {}, '絵'))), '後'), 'name', ['前後']],
        ['数式は飛ばすが、前後は続けて読む', fragment('式', el('span', { class: 'mdag-math' }, 'E=mc'), 'の行'), 'name', ['式の行']],
        ['改行の要素は空白 1 つ', fragment('上', el('br'), '\n下'), 'name', ['上 \n下']],
        ['文字が空白だけ', fragment('  \n ', el('p', {}, ' '), el('p', {}, '\n')), 'all', []],
        ['コメントは読まず、前後は続けて読む', fragment('決', comment(' x '), '済'), 'name', ['決済']],
    ])('%s', (_what, root, scope, expected) => {
        expect(textsOf(root, scope)).toEqual(expected);
    });

    it('改行の要素と改行の文字をまたいで打っても一致する', () => {
        const run = only(fragment('上', el('br'), '\n下'), 'name');
        expect(findRanges(foldText(run.text, run.pre), foldQuery('上 下'))).toEqual([{ start: 0, end: 4 }]);
    });

    it('コードの中は行ごとに切り、空白をそのまま持つ', () => {
        const runs = runsOf(el('pre', {}, el('code', {}, 'a  b\nc')), 'all');
        expect(runs.map((run) => [run.text, run.pre])).toEqual([['a  b', true], ['c', true]]);
    });

    it.each([
        'p', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'td', 'th', 'tr', 'table', 'thead', 'tbody', 'tfoot', 'caption', 'pre', 'blockquote', 'div',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'details', 'summary', 'hr', 'figure', 'figcaption', 'section', 'article', 'header', 'footer', 'address',
    ])('<%s> は、入る所と出る所の両方で切る', (name) => {
        // 閉じた <details> は中を読まないので、開いた形で見る
        const attrs: Record<string, string> = name === 'details' ? { open: '' } : {};
        expect(textsOf(fragment('前', el(name, attrs, '中'), '後'), 'all')).toEqual(['前', '中', '後']);
        expect(textsOf(fragment('前', el(name), '後'), 'all')).toEqual(['前', '後']);
    });

    it.each(['strong', 'em', 'a', 'code', 'span', 'del', 'mark', 'sub', 'sup', 'kbd'])('<%s> の前後と中は続けて読む', (name) => {
        expect(textsOf(fragment('前', el(name, {}, '中'), '後'), 'all')).toEqual(['前中後']);
    });

    it.each<[string, RunNode]>([
        ['svg', foreign('svg', {}, foreign('text', {}, '隠'))],
        ['math', foreign('math', {}, foreign('mi', {}, '隠'))],
        ['script', el('script', {}, '隠')],
        ['style', el('style', {}, '隠')],
        ['template', el('template', {}, '隠')],
        ['textarea', el('textarea', {}, '隠')],
        ['select', el('select', {}, el('option', {}, '隠'))],
        ['ほかのクラスも付いたロゴ', el('span', { class: 'mdag-icon wide' }, '隠')],
    ])('%s の中は読まず、前後は続けて読む', (_name, hidden) => {
        expect(textsOf(fragment('前', hidden, '後'), 'name')).toEqual(['前後']);
        expect(textsOf(fragment('前', hidden, '後'), 'all')).toEqual(['前後']);
    });

    it('別の行に出る数式は、中を読まずに前後を切る', () => {
        const root = fragment('前', el('div', { class: 'mdag-math-block' }, 'E=mc'), '後');
        expect(textsOf(root, 'name')).toEqual(['前', '後']);
        expect(textsOf(root, 'all')).toEqual(['前', '後']);
    });

    it('名前の似たクラスは飛ばさない', () => {
        expect(textsOf(fragment('前', el('span', { class: 'mdag-icons my-mdag-math' }, '中'), '後'), 'name')).toEqual(['前中後']);
    });

    it('子のない木、文字のない木は空', () => {
        expect(runsOf(fragment(), 'name')).toEqual([]);
        expect(runsOf(fragment(), 'all')).toEqual([]);
        expect(runsOf(fragment(el('br')), 'all')).toEqual([]);
        expect(runsOf(fragment(text('')), 'all')).toEqual([]);
        expect(runsOf(fragment(foreign('svg', {}, foreign('path'))), 'name')).toEqual([]);
    });

    it('外側の要素そのものは、境目としても飛ばす相手としても見ない', () => {
        expect(textsOf(el('div', { class: 'mdag-content' }, '決', el('em', {}, '済')), 'name')).toEqual(['決済']);
        expect(textsOf(el('div', { class: 'mdag-details' }, '決', el('em', {}, '済')), 'all')).toEqual(['決済']);
    });

    it('入れ子の境目は、間に文字がなければ余分なまとまりを作らない', () => {
        const root = fragment('\n', el('ul', {}, '\n', el('li', {}, '\n', el('p', {}, '一'), '\n', el('ul', {}, '\n', el('li', {}, '二'), '\n')), '\n'), '\n');
        expect(textsOf(root, 'all')).toEqual(['一', '二']);
    });

    it('解析の結果と同じ形の名前 (記号の絵、文字、詳細の引用ブロック) は、文字だけを読む', () => {
        const root = fragment(foreign('svg', {}, foreign('path')), ' 決済サービスの', el('strong', {}, '選定'), '\n', el('blockquote', { class: 'mdag-details' }, '\n', el('p', {}, '手数料'), '\n'));
        expect(textsOf(root, 'name').map((value) => value.trim())).toEqual(['決済サービスの選定']);
        expect(textsOf(root, 'all').map((value) => value.trim())).toEqual(['決済サービスの選定', '手数料']);
    });

    it('詳細が 2 つ以上あっても、名前では全部を飛ばす', () => {
        const details = (value: string): RunNode => el('blockquote', { class: 'mdag-details' }, el('p', {}, value));
        const root = fragment('名前', details('一'), '続き', details('二'));
        expect(textsOf(root, 'name')).toEqual(['名前', '続き']);
        expect(textsOf(root, 'all')).toEqual(['名前', '一', '続き', '二']);
    });

    it('画面に文字として出ている記法は読む (U13)', () => {
        expect(textsOf(fragment('決済 <!-- メモ -->'), 'name')).toEqual(['決済 <!-- メモ -->']);
        expect(textsOf(fragment(el('p', {}, '[-] 中止')), 'name')).toEqual(['[-] 中止']);
    });

    describe('Markdown に直に書いた HTML で隠してある文字 (U120)', () => {
        it('hidden の付いた要素の中は読まず、行の中のものなら前後を続けて読む', () => {
            expect(textsOf(fragment('前', el('span', { hidden: '' }, '隠'), '後'), 'name')).toEqual(['前後']);
            for (const name of ['p', 'div', 'ul', 'details']) {
                expect(textsOf(fragment('前', el(name, { hidden: '', open: '' }, el('b', {}, '隠')), '後'), 'all').join(''), name).toBe('前後');
            }
        });

        it('閉じた <details> は見出しだけを読み、open の付いたものは中も読む', () => {
            const note = (attrs: Record<string, string>): RunNode => el('details', attrs, el('summary', {}, '補足', el('b', {}, '請求')), '中身', el('p', {}, '控え'));
            for (const scope of ['name', 'all'] as const) {
                expect(textsOf(fragment('前', note({}), '後'), scope)).toEqual(['前', '補足請求', '後']);
                expect(textsOf(fragment('前', note({ open: '' }), '後'), scope)).toEqual(['前', '補足請求', '中身', '控え', '後']);
            }
        });

        it('見出しのない閉じた <details> と、閉じた <details> の中の開いた <details> は、中を読まない', () => {
            expect(textsOf(fragment(el('details', {}, '中身')), 'all')).toEqual([]);
            const inner = el('details', { open: '' }, el('summary', {}, '内の見出し'), '内の中身');
            expect(textsOf(el('div', {}, el('details', {}, el('summary', {}, '外の見出し'), inner)), 'all')).toEqual(['外の見出し']);
            expect(textsOf(el('div', {}, el('details', { open: '' }, el('summary', {}, '外の見出し'), inner)), 'all')).toEqual(['外の見出し', '内の見出し', '内の中身']);
        });
    });

    describe('ふりがな (U121)', () => {
        const sorted = (texts: string[]): string[] => [...texts].sort();

        it('ふりがなを飛ばして、もとの文字を前後と続けて読む。ふりがなは別のまとまりになる', () => {
            const root = fragment('この', el('ruby', {}, '決済', el('rt', {}, 'けっさい')), '画面');
            for (const scope of ['name', 'all'] as const) expect(sorted(textsOf(root, scope))).toEqual(sorted(['この決済画面', 'けっさい']));
        });

        it('1 文字ごとに付けたふりがなでも、もとの文字は続けて読む。ふりがなを囲むかっこ (rp) は画面に出ないので読まない', () => {
            const part = (base: string, reading: string): RunNode[] => [text(base), el('rp', {}, '('), el('rt', {}, reading), el('rp', {}, ')')];
            const texts = textsOf(fragment(el('ruby', {}, ...part('決', 'けっ'), ...part('済', 'さい')), '画面'), 'all');
            expect(texts).toContain('決済画面');
            const readings = texts.filter((value) => value !== '決済画面').join('');
            expect(readings).toBe('けっさい');
        });

        it('ふりがなをまたぐ範囲は、もとの文字のノードを指す', () => {
            const [base, reading, after] = [text('決済'), text('けっさい'), text('画面')];
            const runs = runsOf(fragment(el('ruby', {}, base, el('rt', {}, reading)), after), 'all');
            const spans = (typed: string) => runs.flatMap((run) => findRanges(foldText(run.text, run.pre), foldQuery(typed)).map((range) => spanOf(run, range)));
            expect(spans('決済画面')).toEqual([{ from: base, fromAt: 0, to: after, toAt: 2 }]);
            expect(spans('けっさい')).toEqual([{ from: reading, fromAt: 0, to: reading, toAt: 4 }]);
        });
    });

    it('コードの前後の文字はコードとして扱わず、色付けで要素が分かれた行は続けて読む', () => {
        const code = el('pre', {}, el('code', {}, el('span', {}, 'const'), ' a = 1;\n', el('span', {}, 'let'), ' b;'));
        const runs = runsOf(fragment('前', code, '後'), 'all');
        expect(runs.map((run) => [run.text, run.pre])).toEqual([['前', false], ['const a = 1;', true], ['let b;', true], ['後', false]]);
    });

    it('コードの中の空の行と、頭と終わりの改行は、まとまりにならない', () => {
        expect(textsOf(el('div', {}, el('pre', {}, '\na\n\n  \nb\n')), 'all')).toEqual(['a', 'b']);
    });

    it('深い入れ子の中の文字も読む', () => {
        let inner: RunNode = text('底');
        for (let depth = 0; depth < 200; depth++) inner = el('span', {}, inner);
        expect(textsOf(fragment('前', inner), 'all')).toEqual(['前底']);
    });
});

describe('まとまりの範囲を、文字のノードと位置に直す', () => {
    const [first, bold, last] = [text('決'), text('済サ'), text('ービス')];
    const run = (): TextRun => only(fragment(first, el('strong', {}, bold), last), 'name');

    it('要素をまたぐ範囲は、最初のノードの 0 から太字の中の 1 まで', () => {
        const span = spanOf(run(), { start: 0, end: 2 });
        expect(span).toEqual({ from: first, fromAt: 0, to: bold, toAt: 1 });
        // 同じ形の別のノードではなく、渡した木のノードそのもの (画面の範囲を作るのに使う)
        expect(span?.from).toBe(first);
        expect(span?.to).toBe(bold);
    });

    it('範囲の端が要素の境目なら、範囲の最初の文字と最後の文字のあるノードを指す', () => {
        expect(spanOf(run(), { start: 1, end: 3 })).toEqual({ from: bold, fromAt: 0, to: bold, toAt: 2 });
        expect(spanOf(run(), { start: 0, end: 1 })).toEqual({ from: first, fromAt: 0, to: first, toAt: 1 });
        expect(spanOf(run(), { start: 3, end: 6 })).toEqual({ from: last, fromAt: 0, to: last, toAt: 3 });
    });

    it('全部の範囲', () => {
        expect(spanOf(run(), { start: 0, end: 6 })).toEqual({ from: first, fromAt: 0, to: last, toAt: 3 });
    });

    it('改行の要素をまたぐ範囲は前後の文字のノードを指し、改行の要素だけの範囲は null', () => {
        const [upper, lower] = [text('上'), text('\n下')];
        const broken = only(fragment(upper, el('br'), lower), 'name');
        expect(spanOf(broken, { start: 0, end: 4 })).toEqual({ from: upper, fromAt: 0, to: lower, toAt: 2 });
        expect(spanOf(broken, { start: 1, end: 2 })).toBeNull();
    });

    it('飛ばしたロゴをまたぐ範囲も、前後の文字のノードを指す', () => {
        const [before, after] = [text('前'), text('後')];
        const around = only(fragment(before, el('span', { class: 'mdag-icon' }, ':logo:'), after), 'name');
        expect(spanOf(around, { start: 0, end: 2 })).toEqual({ from: before, fromAt: 0, to: after, toAt: 1 });
    });

    it('コードの 2 行目より後ろは、文字のノードの頭からの位置で返す', () => {
        // 1 つの文字のノードが行ごとのまとまりに分かれるので、まとまりの中の位置とノードの中の位置が違う
        const code = text('a  b\ncd\nef');
        const runs = runsOf(el('pre', {}, el('code', {}, code)), 'all');
        expect(runs.map((line) => line.text)).toEqual(['a  b', 'cd', 'ef']);
        expect(spanOf(runs[0]!, { start: 3, end: 4 })).toEqual({ from: code, fromAt: 3, to: code, toAt: 4 });
        expect(spanOf(runs[1]!, { start: 0, end: 2 })).toEqual({ from: code, fromAt: 5, to: code, toAt: 7 });
        expect(spanOf(runs[2]!, { start: 1, end: 2 })).toEqual({ from: code, fromAt: 9, to: code, toAt: 10 });
    });
});
