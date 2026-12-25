// 一致の一覧の行のデータを確かめる。1 行は、名前 (一致した所に色)、どこに一致したかの印、親の道筋 (ルートを除く)、
// 詳細に一致したときはその前後の文、詳細の中の一致の数。
// 期待の文字は、一致した所を【】で囲み、切った所を … で書く
import { describe, expect, it } from 'vitest';
import { findHits, type FoldedRun, type HitKey } from '../src/search/find';
import { excerptOf, rowsOf, type ResultRow, type RowPiece } from '../src/search/rows';
import { findRanges, foldQuery, foldText } from '../src/search/text';
import { corpusFrom, el, foreign, type DocGroup, type DocRow } from './search-dom';

// 続く同じ種類の区切りは見た目が同じなので、まとめてから書く
function marked(pieces: readonly RowPiece[] | null): string | null {
    if (pieces === null) return null;
    return pieces.map(({ text, hit }) => (hit && text !== '' ? `【${text}】` : text)).join('').replaceAll('】【', '');
}
const hitsIn = (pieces: readonly RowPiece[]): string[] => pieces.filter((piece) => piece.hit).map((piece) => piece.text);
const plain = (pieces: readonly RowPiece[]): string => pieces.map((piece) => piece.text).join('');
const lettersOf = (text: string): number => Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(text)).length;

function rows(doc: readonly DocRow[], typed: string, { groups = [], closed = [] }: { groups?: DocGroup[]; closed?: number[] } = {}): ResultRow[] {
    const corpus = corpusFrom(doc, groups);
    const hits = findHits(corpus, foldQuery(typed), true, () => ({ details: 'popover', tags: 'node' }));
    const result = rowsOf(corpus, hits, new Set(closed));
    expect(result.map((row) => row.key)).toEqual(hits.map((hit) => hit.key));
    return result;
}
function rowOf(result: readonly ResultRow[], key: HitKey): ResultRow {
    const row = result.find((candidate) => candidate.key === key);
    if (row === undefined) throw new Error(`${key} の行がない`);
    return row;
}

describe('道筋', () => {
    const DOC: DocRow[] = [
        { parent: null, name: '決済のリリース' },
        { parent: 1, name: [foreign('svg'), ' 開発\n'], details: '決済を作る' },
        { parent: 2, name: 'Web' },
        { parent: 3, name: '支払い画面 (決済)' },
    ];

    it('ルートを除いた祖先の名前を、外から順に「 › 」でつなぐ', () => {
        expect(rowOf(rows(DOC, '決済'), 'n:4').path).toBe('開発 › Web');
    });

    it('ルート、ルートの直下のノード、グループは空', () => {
        const result = rows(DOC, '決済', { groups: [{ id: 'g', label: '決済の枠', members: [4] }] });
        expect(rowOf(result, 'n:1').path).toBe('');
        expect(rowOf(result, 'n:2').path).toBe('');
        expect(rowOf(result, 'g:g').path).toBe('');
    });

    it('文字のない祖先は「$id」か「名前のないノード」、段落が 2 つの祖先は空白 1 つでつなぐ', () => {
        const result = rows(
            [
                { parent: null, name: '根' },
                { parent: 1, refId: 'done' },
                { parent: 2, name: foreign('svg') },
                { parent: 3, name: [el('p', {}, '前'), '\n', el('p', {}, '後')] },
                { parent: 4, name: '決済' },
            ],
            '決済',
        );
        expect(rowOf(result, 'n:5').path).toBe('$done › 名前のないノード › 前 後');
    });

    it('深い枝でも、途中の祖先を落とさない', () => {
        const deep: DocRow[] = Array.from({ length: 60 }, (_, index) => ({ parent: index === 0 ? null : index, name: index === 59 ? '決済' : `段${index + 1}` }));
        expect(rowOf(rows(deep, '決済'), 'n:60').path).toBe(Array.from({ length: 58 }, (_, index) => `段${index + 2}`).join(' › '));
    });
});

describe('名前', () => {
    // 名前の前後に残った空白は、一覧の行の見た目を変えないので問わない
    const shownTitle = (row: ResultRow): string => (marked(row.title) ?? '').trim();
    const titleOf = (name: DocRow['name'], typed: string): string => shownTitle(rowOf(rows([{ parent: null, name }], typed), 'n:1'));

    it('一致した所に印を付け、同じ名前の中の一致は全部に付ける', () => {
        expect(titleOf('支払い画面', '支払い画面')).toBe('【支払い画面】');
        expect(titleOf('決済と返金と決済', '決済')).toBe('【決済】と返金と【決済】');
        expect(titleOf('決済', '決')).toBe('【決】済');
    });

    it('太字で分かれた名前は続けて書き、段落が 2 つの名前は空白 1 つでつなぐ', () => {
        expect(titleOf(['支払いの決', el('strong', {}, '済画面')], '決済')).toBe('支払いの【決済】画面');
        expect(titleOf([el('p', {}, '前の段落'), '\n', el('p', {}, '決済の段落')], '決済')).toBe('前の段落 【決済】の段落');
        expect(titleOf([el('p', {}, '決済の段落'), el('p', {}, '決済の続き')], '決済')).toBe('【決済】の段落 【決済】の続き');
    });

    it('続く空白と改行は空白 1 つにし、一致の印はずれない', () => {
        expect(titleOf([foreign('svg'), ' 支払い  の\n  決済 画面\n'], '決済')).toBe('支払い の 【決済】 画面');
        expect(titleOf(['上', el('br'), '\n決済'], '上 決')).toBe('【上 決】済');
    });

    it('畳むと長さが変わる文字も、元の文字のまま書く', () => {
        expect(titleOf('㍿決済', '式')).toBe('【㍿】決済');
        expect(titleOf('ｶﾞｲﾄﾞの頁', 'ガイド')).toBe('【ｶﾞｲﾄﾞ】の頁');
        expect(titleOf('ＡＰＩの設計', 'api')).toBe('【ＡＰＩ】の設計');
    });

    it('長い名前は、一致の前に全角 6 字ぶんを残して 80 文字までで切る', () => {
        const title = rowOf(rows([{ parent: null, name: `${'あ'.repeat(100)}決済${'い'.repeat(100)}` }], '決済'), 'n:1').title;
        expect(marked(title)?.startsWith(`…${'あ'.repeat(6)}【決済】い`)).toBe(true);
        expect(plain(title).endsWith('い…')).toBe(true);
        expect(lettersOf(plain(title).replaceAll('…', ''))).toBeLessThanOrEqual(80);
    });

    it('名前の前後の空白と改行 (タスクの記号のあと、詳細の前) は、文字の数に入れず、切っても「…」を付けない', () => {
        const names = [`${'あ'.repeat(12)}決済`, `決済${'い'.repeat(78)}`];
        const result = rows([{ parent: null, name: '根' }, ...names.map((name): DocRow => ({ parent: 1, name: [foreign('svg'), ` ${name}`], details: '詳細' }))], '決済');
        expect(result.map(shownTitle)).toEqual([`${'あ'.repeat(12)}【決済】`, `【決済】${'い'.repeat(78)}`]);
    });

    describe('長い名前の切り出し方 (U122)。半角は 0.5 字と数える', () => {
        const [wide, half] = ['あ'.repeat(12), 'a'.repeat(24)];

        it('一致の終わりが頭から全角 14 字までに入れば、頭から出す', () => {
            for (const before of [wide, half, 'Checkout API v2 の', 'ｱｲｳｴｵ']) expect(titleOf(`${before}決済の担当へ回す`, '決済')).toBe(`${before}【決済】の担当へ回す`);
            expect(titleOf(`${'a'.repeat(26)}pay the rest`, 'pa')).toBe(`${'a'.repeat(26)}【pa】y the rest`);
        });

        it('入らなければ、一致の前に全角 6 字ぶんを残して「…」で切る。名前の全体が短くても同じ', () => {
            expect(titleOf(`${wide}い決済の担当`, '決済')).toBe('…あああああい【決済】の担当');
            expect(titleOf(`${half}bb決済の担当`, '決済')).toBe(`…${'a'.repeat(10)}bb【決済】の担当`);
            expect(titleOf(`${wide}いろはbcde決済`, '決済')).toBe('…あいろはbcde【決済】');
            expect(titleOf('取引先から届いた請求書の内容を確かめてから月末までに決済の担当へ回す', '決済')).toBe('…ら月末までに【決済】の担当へ回す');
        });

        it('一致が長いだけで、前が全角 6 字までなら、切らない', () => {
            const long = '決済の担当へ回す書類の控えを綴じる';
            expect(titleOf(long, long)).toBe(`【${long}】`);
            expect(titleOf(`あああああa${long}`, long)).toBe(`あああああa【${long}】`);
        });

        it('一致が 2 つ以上あれば、最初の一致で決める', () => {
            expect(titleOf(`決済と${'あ'.repeat(20)}と決済`, '決済')).toBe(`【決済】と${'あ'.repeat(20)}と【決済】`);
            expect(titleOf(`${'あ'.repeat(20)}決済と決済`, '決済')).toBe('…ああああああ【決済】と【決済】');
        });

        it('グループの行の、枠の名前も同じに切る', () => {
            const label = (name: string): string => marked(rowOf(rows([{ parent: null, name: '根' }], '決済', { groups: [{ id: 'g', label: name, members: [1] }] }), 'g:g').title) ?? '';
            expect(label(`${wide}決済`)).toBe(`${wide}【決済】`);
            expect(label(`${wide}い決済`)).toBe('…あああああい【決済】');
        });
    });

    it('ふりがなの付いた名前は、もとの文字を続けて書き、またいだ一致に印を付ける (U121)', () => {
        expect(titleOf([el('ruby', {}, '決済', el('rt', {}, 'けっさい')), '画面の説明'], '決済画面')).toContain('【決済画面】の説明');
    });

    it('名前に一致がなければ印を付けず、頭から書く。文字のないノードは「$id」か「名前のないノード」', () => {
        const result = rows(
            [
                { parent: null, name: '根', details: '決済' },
                { parent: 1, refId: 'done', details: '決済' },
                { parent: 1, tags: [['kind', '決済']] },
                { parent: 1, name: 'あ'.repeat(100), details: '決済' },
            ],
            '決済',
        );
        expect(result.slice(0, 3).map(shownTitle)).toEqual(['根', '$done', '名前のないノード']);
        expect(shownTitle(rowOf(result, 'n:4'))).toMatch(/^あ{78,80}…$/);
        expect(hitsIn(rowOf(result, 'n:4').title)).toEqual([]);
    });

    it('グループの行は、空白を詰めた枠の名前', () => {
        const result = rows([{ parent: null, name: '根' }], '決済', { groups: [{ id: 'g', label: ' 本番の  決済\n', members: [1] }] });
        expect(result).toHaveLength(1);
        expect(marked(rowOf(result, 'g:g').title)).toBe('本番の 【決済】');
    });
});

describe('どこに一致したかの印', () => {
    const DOC: DocRow[] = [
        { parent: null, name: '根' },
        { parent: 1, name: '決済', tags: [['kind', '決済']], details: '返金' },
        { parent: 2, name: '決済', tags: [['kind', '決済']] },
        { parent: 2, name: '決済', tags: [['kind', '決済']], details: '決済' },
        { parent: 1, name: '決済' },
    ];
    const marksOf = (closed: number[], groups: DocGroup[] = []): Record<HitKey, string[]> => Object.fromEntries(rows(DOC, '決済', { closed, groups }).map((row) => [row.key, row.marks]));

    it('詳細、タグ、グループ、閉じた枝の順に並べ、名前だけの一致には付けない', () => {
        expect(marksOf([2])).toEqual({ 'n:2': ['tags'], 'n:3': ['tags', 'closed'], 'n:4': ['details', 'tags', 'closed'], 'n:5': [] });
        expect(marksOf([])).toEqual({ 'n:2': ['tags'], 'n:3': ['tags'], 'n:4': ['details', 'tags'], 'n:5': [] });
    });

    it('ノードの右のグループの名前に一致したノードにも「グループ」を付け、タグのあとに置く', () => {
        const groups: DocGroup[] = [{ id: 'team', label: '決済の係', boundary: false, color: null, members: [2, 3, 5] }];
        expect(marksOf([2], groups)).toEqual({ 'n:2': ['tags', 'group'], 'n:3': ['tags', 'group', 'closed'], 'n:4': ['details', 'tags', 'closed'], 'n:5': ['group'] });
    });

    it('グループには「グループ」を付け、「閉じた枝」は全部のメンバーが畳まれているときだけ', () => {
        const groups: DocGroup[] = [{ id: 'inside', label: '決済 a', members: [3, 4] }, { id: 'across', label: '決済 b', members: [4, 5] }];
        expect(marksOf([2], groups)).toMatchObject({ 'g:inside': ['group', 'closed'], 'g:across': ['group'] });
    });
});

describe('詳細の前後の文と数', () => {
    const detailRow = (details: NonNullable<DocRow['details']>, typed = '決済'): ResultRow => rowOf(rows([{ parent: null, name: '根', details }], typed), 'n:1');

    it('詳細に 3 か所あれば、最初の一致の前後を書き、数は 3', () => {
        const row = detailRow(`決済代行の契約書${'あ'.repeat(200)}決済${'い'.repeat(200)}決済`);
        expect(row.detailCount).toBe(3);
        expect(marked(row.excerpt)?.startsWith('【決済】代行の契約書あ')).toBe(true);
        expect(hitsIn(row.excerpt ?? [])).toEqual(['決済']);
    });

    it('書いた範囲に入っている一致には、全部に印を付ける', () => {
        const row = detailRow('決済代行と決済画面');
        expect(row.detailCount).toBe(2);
        expect(marked(row.excerpt)).toBe('【決済】代行と【決済】画面');
    });

    it('200 文字の詳細の 100 文字目に一致したら、前の 20 文字から書き、前後の両方に「…」を付ける', () => {
        const row = detailRow(`${'あ'.repeat(100)}決済${'い'.repeat(98)}`);
        const excerpt = row.excerpt ?? [];
        expect(row.detailCount).toBe(1);
        expect(hitsIn(excerpt)).toEqual(['決済']);
        expect(marked(excerpt)?.startsWith(`…${'あ'.repeat(20)}【決済】い`)).toBe(true);
        expect(plain(excerpt).endsWith('い…')).toBe(true);
        // 全体の 90 文字に「…」を数えるかは決まっていないので、2 文字の幅で見る
        const letters = lettersOf(plain(excerpt).replaceAll('…', ''));
        expect(letters).toBeLessThanOrEqual(90);
        expect(letters).toBeGreaterThanOrEqual(88);
    });

    it('詳細が 2 つ以上のまとまりなら、最初に一致したまとまりだけを書き、数は全部を足す', () => {
        const row = detailRow([el('p', {}, '前置き'), el('p', {}, '次の決済と決済'), el('ul', {}, el('li', {}, '決済'), el('li', {}, '返金'))]);
        expect(marked(row.excerpt)).toBe('次の【決済】と【決済】');
        expect(row.detailCount).toBe(3);
    });

    it('続く空白と改行は空白 1 つにする', () => {
        expect(marked(detailRow('前の  文\n   決済  と\n続き').excerpt)).toBe('前の 文 【決済】 と 続き');
    });

    it('詳細に一致がなければ、前後の文はなく、数は 0', () => {
        const [node, group] = [rows([{ parent: null, name: '決済', details: '返金' }], '決済'), rows([{ parent: null, name: '根', details: '決済' }], '枠', { groups: [{ id: 'g', label: '枠', members: [1] }] })];
        expect(rowOf(node, 'n:1')).toMatchObject({ excerpt: null, detailCount: 0 });
        expect(rowOf(group, 'g:g')).toMatchObject({ excerpt: null, detailCount: 0 });
    });
});

describe('行の並び', () => {
    it('一致がなければ行もない', () => {
        expect(rows([{ parent: null, name: '決済' }], '返金')).toEqual([]);
        expect(rows([{ parent: null, name: '決済' }], '')).toEqual([]);
    });

    it('一致 1 件に 1 行で、一致の並びのまま', () => {
        const result = rows([{ parent: null, name: '決済', details: '決済' }, { parent: 1, name: '決済' }], '決済', { groups: [{ id: 'g', label: '決済', members: [2] }] });
        expect(result.map((row) => row.key)).toEqual(['n:1', 'g:g', 'n:2']);
    });
});

describe('一致の前後を切り出す', () => {
    const cut = (text: string, typed: string, before: number, max: number): RowPiece[] => {
        const run: FoldedRun = { text, ...foldText(text) };
        return excerptOf(run, findRanges(run, foldQuery(typed)), before, max);
    };

    it('全部が収まれば、そのまま書いて「…」を付けない', () => {
        expect(marked(cut('次の決済画面', '決済', 20, 90))).toBe('次の【決済】画面');
        expect(marked(cut('決済', '決済', 20, 90))).toBe('【決済】');
        expect(marked(cut('決済', '決済', 0, 2))).toBe('【決済】');
    });

    it('一致の前が残す文字の数ちょうどなら切らず、1 文字でも多ければ切って「…」を付ける', () => {
        expect(marked(cut(`${'あ'.repeat(5)}決済`, '決済', 5, 20))).toBe('あああああ【決済】');
        expect(marked(cut(`${'あ'.repeat(6)}決済`, '決済', 5, 20))).toBe('…あああああ【決済】');
        expect(marked(cut('あ決済', '決済', 0, 20))).toBe('…【決済】');
    });

    it('全体の数ちょうどなら後ろを切らず、1 文字でも多ければ切って「…」を付ける', () => {
        expect(marked(cut(`決済${'い'.repeat(8)}`, '決済', 5, 10))).toBe(`【決済】${'い'.repeat(8)}`);
        expect(marked(cut(`決済${'い'.repeat(9)}`, '決済', 5, 10))).toMatch(/^【決済】い{7,8}…$/);
    });

    it('一致がなければ頭から書く', () => {
        expect(marked(cut('決済画面', '返金', 5, 10))).toBe('決済画面');
        expect(marked(cut('あ'.repeat(30), '返金', 5, 10))).toMatch(/^あ{9,10}…$/);
        expect(marked(cut('', '返金', 5, 10))).toBe('');
    });

    it('「…」は一致した所の色に入れない', () => {
        for (const piece of cut(`${'あ'.repeat(50)}決済${'い'.repeat(50)}`, '決済', 5, 7)) {
            if (piece.hit) expect(piece.text).toBe('決済');
        }
        const long = cut('決済'.repeat(50), '決済'.repeat(50), 5, 10);
        expect(hitsIn(long).join('')).toMatch(/^(決済)+決?$/);
        expect(lettersOf(plain(long).replaceAll('…', ''))).toBeLessThanOrEqual(10);
        expect(plain(long).endsWith('…')).toBe(true);
    });

    it.each(['👨‍👩‍👧', '👍🏽', '𠮷', 'ｶﾞ', 'か\u3099', '❤\uFE0F'])('切る所は画面の 1 文字の境目: %s', (letter) => {
        const pieces = cut(`${letter.repeat(30)}決済${letter.repeat(60)}`, '決済', 20, 50);
        const [front, back] = plain(pieces).split('決済');
        expect(front).toBe(`…${letter.repeat(20)}`);
        expect(back?.endsWith('…')).toBe(true);
        expect(back?.slice(0, -1).replaceAll(letter, '')).toBe('');
        expect(lettersOf(back?.slice(0, -1) ?? '')).toBeGreaterThanOrEqual(26);
        expect(lettersOf(back?.slice(0, -1) ?? '')).toBeLessThanOrEqual(28);
    });
});
