// 文書の文字を覚えて一致を並べる所、畳まれているか、移る先、「中に N 件」の数え方を確かめる。
// 期待は要件から導く: 件数はノードとグループの数。順番は文書の順で、グループは最初のメンバーのノードの前。
// 1 つのノードの名前と詳細とタグに一致があっても 1 件。文書が出さないと決めた詳細とタグは探さない
import { describe, expect, it } from 'vitest';
import { emptyModel } from '../src/model/model';
import { ancestorsOf, corpusOf, findHits, insideCounts, isFolded, memberOf, type Corpus, type Hit, type InsideCount, type ShownPlaces } from '../src/search/find';
import { foldQuery } from '../src/search/text';
import { corpusFrom, docOf, el, foreign, seededInts, type DocGroup, type DocRow } from './search-dom';

const EVERYWHERE: ShownPlaces = { details: 'node', tags: 'node' };
const find = (corpus: Corpus, typed: string, details = true, shown: (id: number) => ShownPlaces = () => EVERYWHERE): Hit[] => findHits(corpus, foldQuery(typed), details, shown);
const keysOf = (hits: readonly Hit[]): string[] => hits.map((hit) => hit.key);
const idsTo = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);

describe('文書の文字を覚える', () => {
    it('空の文書は、ノードもグループもなく、何を打っても一致しない', () => {
        const corpus = corpusOf({ nodes: [], frontmatter: {}, extracted: false, styleUrls: [], taskIcons: null }, emptyModel(), () => {
            throw new Error('読む HTML はない');
        });
        expect(corpus).toEqual({ nodes: [], groups: [] });
        expect(find(corpus, '決済')).toEqual([]);
    });

    it('ノードは番号の順に並び、名前、詳細、タグを分けて持つ', () => {
        const corpus = corpusFrom([
            { parent: null, name: '根' },
            { parent: 1, name: ['支払い', el('strong', {}, '画面')], details: [el('p', {}, '一'), el('p', {}, '二')], tags: [['owner', 'sato'], ['urgent']] },
        ]);
        expect(corpus.nodes.map(({ id, parent, refText }) => [id, parent, refText])).toEqual([[1, null, '根'], [2, 1, '支払い画面']]);
        const [root, screen] = corpus.nodes;
        expect(root?.details).toEqual([]);
        expect(root?.tags).toBeNull();
        expect(screen?.name.map((run) => run.text.trim())).toEqual(['支払い画面']);
        expect(screen?.details.map((run) => run.text)).toEqual(['一', '二']);
        expect(screen?.tags?.text).toBe('#owner:sato #urgent');
    });

    it('一覧に出す名前は、続く空白と改行を 1 つに詰め、前後の空白を除いた名前', () => {
        const corpus = corpusFrom([
            { parent: null, name: [foreign('svg'), ' 決済の\n  呼び出し'], details: '詳細' },
            { parent: 1, name: [el('p', {}, '前の段落'), '\n', el('p', {}, '後の段落')] },
        ]);
        expect(corpus.nodes.map((node) => node.title)).toEqual(['決済の 呼び出し', '前の段落 後の段落']);
    });

    it('文字のないノードの名前は、「$id」か「名前のないノード」', () => {
        const corpus = corpusFrom([
            { parent: null, name: '' },
            { parent: 1, refId: 'done' },
            { parent: 1, name: [foreign('svg'), ' '], refId: 'icon' },
            { parent: 1, name: el('span', { class: 'mdag-icon' }, ':logo:'), tags: [['a', 'x']] },
            { parent: 1, name: '名前', refId: 'named' },
        ]);
        expect(corpus.nodes.map((node) => node.title)).toEqual(['名前のないノード', '$done', '$icon', '名前のないノード', '名前']);
        expect(corpus.nodes[0]?.name).toEqual([]);
    });

    it('グループは、枠を出してメンバーのいるものだけを、書いた順で持つ', () => {
        const corpus = corpusFrom(
            [{ parent: null, name: '根' }, { parent: 1, name: '一' }, { parent: 1, name: '二' }, { parent: 1, name: '三' }],
            [
                { id: 'z', label: '決済  開発', members: [2, 4] },
                { id: 'plain', boundary: false, members: [2] },
                { id: 'empty', members: [] },
                { id: 'a', label: ' 企画\n', members: [3, 4] },
            ],
        );
        expect(corpus.groups.map(({ id, label, members }) => [id, label.text, members])).toEqual([['z', '決済 開発', [2, 4]], ['a', '企画', [3, 4]]]);
    });
});

describe('一致を並べる', () => {
    it('名前と詳細とタグの全部に一致するノードは 1 件で、3 つに範囲がある', () => {
        const corpus = corpusFrom([{ parent: null, name: '根' }, { parent: 1, name: '決済', details: '次の決済と決済', tags: [['kind', '決済']] }]);
        expect(find(corpus, '決済')).toEqual([
            {
                kind: 'node',
                key: 'n:2',
                id: 2,
                name: [{ run: 0, ranges: [{ start: 0, end: 2 }] }],
                details: [{ run: 0, ranges: [{ start: 2, end: 4 }, { start: 5, end: 7 }] }],
                tags: [{ start: 6, end: 8 }],
                groups: [],
            },
        ]);
    });

    it('詳細を探さないときは、詳細だけの一致は 0 件で、ほかにも一致するノードからは詳細の範囲だけが消える', () => {
        const corpus = corpusFrom([{ parent: null, name: '根', details: '決済' }, { parent: 1, name: '決済', details: '決済' }]);
        expect(keysOf(find(corpus, '決済'))).toEqual(['n:1', 'n:2']);
        expect(find(corpus, '決済', false)).toEqual([{ kind: 'node', key: 'n:2', id: 2, name: [{ run: 0, ranges: [{ start: 0, end: 2 }] }], details: [], tags: [], groups: [] }]);
    });

    it('詳細を探さなくても、タグは探す (U42)', () => {
        const corpus = corpusFrom([{ parent: null, name: '根', tags: [['kind', '決済']] }]);
        expect(keysOf(find(corpus, '決済', false))).toEqual(['n:1']);
    });

    it('文書が出さないと決めた詳細では一致しない。名前とタグでは一致する', () => {
        const corpus = corpusFrom([{ parent: null, name: '根', details: '決済' }, { parent: 1, name: '決済', details: '決済', tags: [['kind', '決済']] }]);
        const hits = find(corpus, '決済', true, () => ({ details: 'none', tags: 'node' }));
        expect(hits).toMatchObject([{ key: 'n:2', details: [], tags: [{ start: 6, end: 8 }] }]);
        expect(hits).toHaveLength(1);
    });

    it('文書が出さないと決めたタグでは一致しない。名前と詳細では一致する', () => {
        const corpus = corpusFrom([{ parent: null, name: '根', tags: [['kind', '決済']] }, { parent: 1, name: '決済', details: '決済', tags: [['kind', '決済']] }]);
        const hits = find(corpus, '決済', true, () => ({ details: 'node', tags: 'none' }));
        expect(hits).toMatchObject([{ key: 'n:2', details: [{ run: 0 }], tags: [] }]);
        expect(hits).toHaveLength(1);
    });

    it('出す場所はノードごとに見る。吹き出しに出るものは探す', () => {
        const row: DocRow = { parent: 1, name: '名前', details: '決済', tags: [['kind', '決済']] };
        const corpus = corpusFrom([{ parent: null, name: '根' }, row, row, row]);
        const places: Record<number, ShownPlaces> = { 2: { details: 'none', tags: 'none' }, 3: { details: 'popover', tags: 'none' }, 4: { details: 'none', tags: 'popover' } };
        const hits = find(corpus, '決済', true, (id) => places[id] ?? EVERYWHERE);
        expect(hits).toMatchObject([{ key: 'n:3', details: [{ run: 0 }], tags: [] }, { key: 'n:4', details: [], tags: [{ start: 6, end: 8 }] }]);
    });

    it('タグは画面に出る形 (#キー:値) の文字で探し、続くタグは空白 1 つでつながる', () => {
        const corpus = corpusFrom([{ parent: null, name: '根', tags: [['kind', '決済']] }, { parent: 1, name: '子', tags: [['a', 'x'], ['b', 'y']] }]);
        expect(find(corpus, '決済')).toMatchObject([{ key: 'n:1', tags: [{ start: 6, end: 8 }] }]);
        expect(find(corpus, 'kind:決')).toMatchObject([{ key: 'n:1', tags: [{ start: 1, end: 7 }] }]);
        expect(find(corpus, 'x #b')).toMatchObject([{ key: 'n:2', tags: [{ start: 3, end: 7 }] }]);
        expect(find(corpus, 'x  #b')).toEqual([]);
    });

    it('名前のないタグだけのノードも一致する', () => {
        const corpus = corpusFrom([{ parent: null, name: '根' }, { parent: 1, tags: [['kind', '決済']] }]);
        expect(find(corpus, '決済')).toEqual([{ kind: 'node', key: 'n:2', id: 2, name: [], details: [], tags: [{ start: 6, end: 8 }], groups: [] }]);
    });

    it('名前が段落 2 つのとき、またぐ文字では一致せず、それぞれの段落では一致する', () => {
        const corpus = corpusFrom([{ parent: null, name: [el('p', {}, '前の決'), el('p', {}, '済の後')] }]);
        for (const typed of ['決済', '決 済']) expect(find(corpus, typed)).toEqual([]);
        expect(find(corpus, '済の')).toMatchObject([{ name: [{ run: 1, ranges: [{ start: 0, end: 2 }] }] }]);
        expect(find(corpus, 'の')).toMatchObject([{ name: [{ run: 0, ranges: [{ start: 1, end: 2 }] }, { run: 1, ranges: [{ start: 1, end: 2 }] }] }]);
    });

    it('太字で分かれた名前にも、項目が 2 つある詳細にも、続けて読める分だけ一致する', () => {
        const corpus = corpusFrom([{ parent: null, name: ['決', el('strong', {}, '済')], details: el('ul', {}, el('li', {}, '売上'), el('li', {}, '決済')) }]);
        expect(find(corpus, '決済')).toMatchObject([{ name: [{ run: 0, ranges: [{ start: 0, end: 2 }] }], details: [{ run: 1, ranges: [{ start: 0, end: 2 }] }] }]);
        expect(find(corpus, '上決')).toEqual([]);
        // 名前の終わりと詳細の始まりもつながない
        expect(find(corpus, '済売')).toEqual([]);
    });

    it('全角と半角、大文字と小文字の違いは、名前、詳細、タグ、枠の名前のどれでも区別しない', () => {
        const corpus = corpusFrom(
            [{ parent: null, name: 'ＡＰＩ' }, { parent: 1, name: '子', details: 'Api' }, { parent: 1, name: '子', tags: [['kind', 'API']] }, { parent: 1, name: '子' }],
            [{ id: 'g', label: 'ａｐｉ の枠', members: [4] }],
        );
        expect(keysOf(find(corpus, 'aPi'))).toEqual(['n:1', 'n:2', 'n:3', 'g:g']);
    });

    it('何も打っていなければ空', () => {
        const corpus = corpusFrom([{ parent: null, name: '決済' }], [{ id: 'g', label: '決済', members: [1] }]);
        expect(find(corpus, '')).toEqual([]);
        expect(find(corpus, ' \u3000')).toEqual([]);
    });

    it('一致がなければ空', () => {
        expect(find(corpusFrom([{ parent: null, name: '決済' }]), '返金')).toEqual([]);
    });

    it('refText にしかない文字と $id では一致しない (画面に出る文字だけを探す)', () => {
        const { parsed, model, read } = docOf([{ parent: null, name: '根', refId: 'done' }]);
        const corpus = corpusOf({ ...parsed, nodes: parsed.nodes.map((node) => ({ ...node, refText: 'E=mc^2' })) }, model, read);
        expect(find(corpus, 'mc')).toEqual([]);
        expect(find(corpus, 'done')).toEqual([]);
        expect(find(corpusFrom([{ parent: null, refId: 'done' }]), 'done')).toEqual([]);
    });
});

describe('グループの一致', () => {
    // 1 > 2 > 3、1 > 4 > 5。どのノードの名前にも、枠の名前と同じ文字が入る
    const ROWS: DocRow[] = [
        { parent: null, name: '決済 1' },
        { parent: 1, name: '決済 2' },
        { parent: 2, name: '決済 3' },
        { parent: 1, name: '決済 4' },
        { parent: 4, name: '決済 5' },
    ];
    const order = (...groups: DocGroup[]): string[] => keysOf(find(corpusFrom(ROWS, groups), '決済'));

    it('色だけを決めて枠を出さないグループと、メンバーのないグループには一致しない', () => {
        const corpus = corpusFrom(ROWS, [{ id: 'plain', label: '枠なし', boundary: false, members: [2] }, { id: 'empty', label: '枠だけ', members: [] }]);
        expect(find(corpus, '枠')).toEqual([]);
    });

    it('色を決めていないグループの名前は、ノードの右の文字 (%名前) としてメンバーごとに一致する', () => {
        const groups: DocGroup[] = [{ id: 'a', label: '内装  の係', boundary: false, color: null, members: [2, 3] }, { id: 'b', label: '内装の電気', boundary: false, color: null, members: [3] }];
        const corpus = corpusFrom(ROWS, groups);
        const hits = find(corpus, '内装');
        expect(keysOf(hits)).toEqual(['n:2', 'n:3']);
        expect(hits[1]).toMatchObject({ kind: 'node', name: [], details: [], tags: [], groups: [{ start: 1, end: 3 }, { start: 9, end: 11 }] });
        // 続く空白は 1 つに詰めて比べ、頭の「%」も、2 つの名前の間の空白も、画面に出る文字として探す
        expect(keysOf(find(corpus, '%内装 の係'))).toEqual(['n:2', 'n:3']);
        expect(keysOf(find(corpus, '係 %内装'))).toEqual(['n:3']);
    });

    it('色を決めていないグループの名前は、詳細を探さないときも、詳細とタグを出さないノードでも探す', () => {
        const corpus = corpusFrom(ROWS, [{ id: 'a', label: '内装', boundary: false, color: null, members: [2] }]);
        expect(keysOf(find(corpus, '内装', false, () => ({ details: 'none', tags: 'none' })))).toEqual(['n:2']);
    });

    it('枠を出して色を決めていないグループは、枠と、メンバーの右の文字の両方で一致する', () => {
        const corpus = corpusFrom(ROWS, [{ id: 'a', label: '内装', color: null, members: [3, 4] }]);
        expect(keysOf(find(corpus, '内装'))).toEqual(['g:a', 'n:3', 'n:4']);
    });

    it('最初のメンバーのノードの前に入り、メンバーと、詰めた枠の名前の中の範囲を持つ', () => {
        const corpus = corpusFrom(ROWS, [{ id: 'build', label: '本番  決済', members: [5] }]);
        const hits = find(corpus, '決済');
        expect(keysOf(hits)).toEqual(['n:1', 'n:2', 'n:3', 'n:4', 'g:build', 'n:5']);
        expect(hits[4]).toEqual({ kind: 'group', key: 'g:build', group: 'build', members: [5], ranges: [{ start: 3, end: 5 }] });
    });

    it('最初のメンバーが同じグループは、groups に書いた順 (U16)', () => {
        expect(order({ id: 'z', label: '決済 z', members: [2, 3] }, { id: 'a', label: '決済 a', members: [2] })).toEqual(['n:1', 'g:z', 'g:a', 'n:2', 'n:3', 'n:4', 'n:5']);
    });

    it('入れ子のグループは、それぞれの最初のメンバーの前', () => {
        const outer = { id: 'outer', label: '決済 外', members: [2, 3, 4, 5] };
        const inner = { id: 'inner', label: '決済 内', members: [5] };
        const expected = ['n:1', 'g:outer', 'n:2', 'n:3', 'n:4', 'g:inner', 'n:5'];
        expect(order(outer, inner)).toEqual(expected);
        // 書いた順より文書の順が先に効く
        expect(order(inner, outer)).toEqual(expected);
    });

    it('一部だけ重なるグループと、メンバーの番号が飛んでいるグループ', () => {
        const hits = find(corpusFrom(ROWS, [{ id: 'a', label: '決済 a', members: [3, 4] }, { id: 'b', label: '決済 b', members: [2, 5] }]), '決済');
        expect(keysOf(hits)).toEqual(['n:1', 'g:b', 'n:2', 'g:a', 'n:3', 'n:4', 'n:5']);
        expect(hits.filter((hit) => hit.kind === 'group').map((hit) => hit.members)).toEqual([[2, 5], [3, 4]]);
    });

    it('枠の名前だけが一致しても、最初のメンバーの位置に入り、件数は枠の数によらず 1 件 (U15)', () => {
        const rows: DocRow[] = [{ parent: null, name: '根' }, { parent: 1, name: '開発' }, { parent: 1, name: 'ほか' }, { parent: 1, name: '開発' }];
        // 2 番と 4 番は離れているので、図では枠が 2 つに分かれる
        expect(keysOf(find(corpusFrom(rows, [{ id: 'g', label: '開発の枠', members: [2, 4] }]), '開発'))).toEqual(['g:g', 'n:2', 'n:4']);
        expect(keysOf(find(corpusFrom(rows, [{ id: 'g', label: '開発の枠', members: [2, 4] }]), '枠'))).toEqual(['g:g']);
    });

    it('グループの名前 (frontmatter のキー) では一致しない', () => {
        expect(find(corpusFrom(ROWS, [{ id: 'build', label: '本番', members: [2] }]), 'build')).toEqual([]);
    });
});

// 見本の文書と同じ形: 決済機能のリリース。基盤 (20) と監視 (21) が初めから畳まれている
const SAMPLE_ROWS: DocRow[] = [
    { parent: null, name: '決済機能のリリース' },
    { parent: 1, name: '企画' },
    { parent: 2, name: '解約理由の分析' },
    { parent: 2, name: '決済サービスの選定', details: el('p', {}, '手数料と入金の早さで、決済代行の 3 社を比べた。') },
    { parent: 2, name: '法務確認', details: el('p', {}, '決済代行の契約書と、特定商取引法の表記を確かめる。'), tags: [['owner', 'sato']] },
    { parent: 1, name: '開発' },
    { parent: 6, name: 'Web' },
    { parent: 7, name: '着手準備' },
    { parent: 7, name: '支払い画面', details: el('p', {}, 'カード番号は画面で持たず、決済サービスの入力欄を埋め込む。') },
    { parent: 7, name: '結合' },
    { parent: 6, name: 'モバイル' },
    { parent: 11, name: '着手準備' },
    { parent: 11, name: '購入の復元', tags: [['owner', 'sato']] },
    { parent: 11, name: '結合' },
    { parent: 6, name: 'API' },
    { parent: 15, name: '着手準備' },
    { parent: 15, name: '決済の呼び出し', tags: [['owner', 'tanaka']] },
    { parent: 15, name: '返金の処理', tags: [['kind', '決済']] },
    { parent: 15, name: '結合' },
    { parent: 6, name: '基盤' },
    { parent: 20, name: '監視' },
    { parent: 21, name: '決済の失敗率の通知' },
    { parent: 21, name: 'ログの保存' },
    { parent: 20, name: '秘密鍵の管理' },
    { parent: 20, name: '決済サービスの接続設定' },
    { parent: 1, name: el('strong', {}, '開発完了'), refId: 'done' },
    { parent: 1, name: '受け入れテスト' },
    { parent: 27, name: '請求額の突き合わせ' },
    { parent: 27, name: '負荷試験', details: el('p', {}, '決済の呼び出しを 1 秒に 50 件まで上げる。') },
    { parent: 27, name: 'セキュリティ診断' },
    { parent: 1, name: el('strong', {}, 'リリース判定'), refId: 'go' },
    { parent: 1, name: '公開' },
    { parent: 32, name: '料金ページの公開' },
    { parent: 32, name: '案内メール' },
    { parent: 32, name: 'サポート窓口の準備', tags: [['owner', 'sato']] },
];
const SAMPLE_GROUPS: DocGroup[] = [
    { id: 'plan', label: '企画', members: idsTo(2, 5) },
    { id: 'build', label: '決済の開発', members: idsTo(6, 25) },
    { id: 'qa', label: '品質保証', members: idsTo(27, 30) },
];

describe('見本の文書で「決済」を探す', () => {
    const corpus = corpusFrom(SAMPLE_ROWS, SAMPLE_GROUPS);
    const hits = find(corpus, '決済');

    it('10 件で、4 件目が枠の名前', () => {
        expect(keysOf(hits)).toEqual(['n:1', 'n:4', 'n:5', 'g:build', 'n:9', 'n:17', 'n:18', 'n:22', 'n:25', 'n:29']);
    });

    it('詳細を探さないと、詳細だけに一致した 3 件が消える', () => {
        expect(keysOf(find(corpus, '決済', false))).toEqual(['n:1', 'n:4', 'g:build', 'n:17', 'n:18', 'n:22', 'n:25']);
    });

    it('畳まれているのは 2 件で、外側の閉じた枝 (基盤) に「中に 2 件」が付く', () => {
        const closed = new Set([20, 21]);
        expect(keysOf(hits.filter((hit) => isFolded(corpus, hit, closed)))).toEqual(['n:22', 'n:25']);
        expect(insideCounts(corpus, hits, closed)).toEqual([{ branch: 20, count: 2, first: 'n:22' }]);
    });
});

// 木は 1 > 2 > 3 > 4、2 > 5、1 > 6 > 7。matching の番号のノードと、groups の枠の名前が一致する
function treeWith(matching: readonly number[], groups: ReadonlyArray<readonly number[]> = []): { corpus: Corpus; hits: Hit[] } {
    const parents = [null, 1, 2, 3, 2, 1, 6];
    const corpus = corpusFrom(
        parents.map((parent, index) => ({ parent, name: matching.includes(index + 1) ? '当たり' : 'ほか' })),
        groups.map((members, index) => ({ id: `g${index + 1}`, label: '当たりの枠', members: [...members] })),
    );
    return { corpus, hits: find(corpus, '当たり') };
}
const onlyHit = (tree: { corpus: Corpus; hits: Hit[] }): [Corpus, Hit] => {
    expect(tree.hits).toHaveLength(1);
    return [tree.corpus, tree.hits[0]!];
};

describe('祖先', () => {
    it('近い順に並び、自分は入らない。ルートは空', () => {
        const { corpus } = treeWith([]);
        expect(ancestorsOf(corpus, 4)).toEqual([3, 2, 1]);
        expect(ancestorsOf(corpus, 7)).toEqual([6, 1]);
        expect(ancestorsOf(corpus, 1)).toEqual([]);
    });
});

describe('畳まれているか', () => {
    it('ノードは、祖先のどれかが閉じていれば畳まれている。自分が閉じていても自分は見える', () => {
        const [corpus, hit] = onlyHit(treeWith([4]));
        expect(isFolded(corpus, hit, new Set([3]))).toBe(true);
        expect(isFolded(corpus, hit, new Set([1]))).toBe(true);
        expect(isFolded(corpus, hit, new Set([4]))).toBe(false);
        expect(isFolded(corpus, hit, new Set([5, 6]))).toBe(false);
        expect(isFolded(corpus, hit, new Set())).toBe(false);
    });

    it('グループは、全部のメンバーが畳まれているときだけ畳まれている', () => {
        const [corpus, hit] = onlyHit(treeWith([], [[4, 6]]));
        expect(isFolded(corpus, hit, new Set([3]))).toBe(false);
        expect(isFolded(corpus, hit, new Set([1]))).toBe(true);
        const [narrow, single] = onlyHit(treeWith([], [[4]]));
        expect(isFolded(narrow, single, new Set([3]))).toBe(true);
        const [apart, both] = onlyHit(treeWith([], [[4, 7]]));
        expect(isFolded(apart, both, new Set([3, 6]))).toBe(true);
    });
});

describe('移る先のノード', () => {
    it('ノードの一致は、畳まれていてもそのノード', () => {
        const [corpus, hit] = onlyHit(treeWith([4]));
        expect(memberOf(corpus, hit, new Set())).toBe(4);
        expect(memberOf(corpus, hit, new Set([2]))).toBe(4);
    });

    it('グループの一致は見えている最初のメンバーで (U43)、全部が畳まれていれば最初のメンバー', () => {
        const [corpus, hit] = onlyHit(treeWith([], [[4, 6]]));
        expect(memberOf(corpus, hit, new Set())).toBe(4);
        expect(memberOf(corpus, hit, new Set([3]))).toBe(6);
        expect(memberOf(corpus, hit, new Set([1]))).toBe(4);
        const [narrow, single] = onlyHit(treeWith([], [[4]]));
        expect(memberOf(narrow, single, new Set([3]))).toBe(4);
        const [branch, own] = onlyHit(treeWith([], [[3, 4]]));
        // メンバーの枝そのものが閉じていても、その枝の頭のノードは見えている
        expect(memberOf(branch, own, new Set([3]))).toBe(3);
    });
});

describe('閉じた枝の「中に N 件」', () => {
    const counts = (tree: { corpus: Corpus; hits: Hit[] }, ...folds: number[]): InsideCount[] => insideCounts(tree.corpus, tree.hits, new Set(folds)).sort((a, b) => a.branch - b.branch);

    it('閉じた枝の中の閉じた枝は、見えている外側の枝にまとめる', () => {
        expect(counts(treeWith([4, 5]), 2, 3)).toEqual([{ branch: 2, count: 2, first: 'n:4' }]);
        expect(counts(treeWith([4, 5]), 3)).toEqual([{ branch: 3, count: 1, first: 'n:4' }]);
    });

    it('閉じた枝がないとき、一致がないとき、閉じた枝そのものだけが一致するときは空', () => {
        expect(counts(treeWith([4, 5]))).toEqual([]);
        expect(counts(treeWith([]), 2, 3)).toEqual([]);
        expect(counts(treeWith([3]), 3)).toEqual([]);
        expect(counts(treeWith([2, 3, 6]), 3, 6)).toEqual([]);
    });

    it('別々の閉じた枝は、それぞれに数える', () => {
        expect(counts(treeWith([4, 5, 7]), 2, 6)).toEqual([{ branch: 2, count: 2, first: 'n:4' }, { branch: 6, count: 1, first: 'n:7' }]);
    });

    it('ルートが閉じていれば、ルートのほかの全部がルートの中', () => {
        expect(counts(treeWith([1, 2, 4, 7], [[4]]), 1, 3)).toEqual([{ branch: 1, count: 4, first: 'n:2' }]);
    });

    it('グループは、全部のメンバーが隠れているときだけ、最初のメンバーのいる枝に 1 件 (U51)', () => {
        expect(counts(treeWith([], [[4]]), 3)).toEqual([{ branch: 3, count: 1, first: 'g:g1' }]);
        expect(counts(treeWith([], [[4, 5]]), 2)).toEqual([{ branch: 2, count: 1, first: 'g:g1' }]);
        expect(counts(treeWith([], [[4, 6]]), 3)).toEqual([]);
        expect(counts(treeWith([], [[4, 7]]), 3, 6)).toEqual([{ branch: 3, count: 1, first: 'g:g1' }]);
        expect(counts(treeWith([], [[4, 7]]), 6)).toEqual([]);
    });

    it('同じ枝の中では、文書の順で最初の一致を持つ。グループは最初のメンバーのノードより先', () => {
        expect(counts(treeWith([4, 5], [[4, 5]]), 2)).toEqual([{ branch: 2, count: 3, first: 'g:g1' }]);
        expect(counts(treeWith([4, 5], [[5]]), 2)).toEqual([{ branch: 2, count: 3, first: 'n:4' }]);
    });

    it('畳まれている一致を除いて渡せば、どの枝にも付かない (U6)', () => {
        const { corpus, hits } = treeWith([1, 4, 5, 7], [[4], [4, 7], [2, 4]]);
        const closed = new Set([2, 6]);
        const kept = hits.filter((hit) => !isFolded(corpus, hit, closed));
        expect(keysOf(kept)).toEqual(['n:1', 'g:g3']);
        expect(insideCounts(corpus, kept, closed)).toEqual([]);
    });
});

describe('深い枝', () => {
    const DEPTH = 300;
    const rows: DocRow[] = idsTo(1, DEPTH).map((id) => ({ parent: id === 1 ? null : id - 1, name: id === DEPTH ? '底の決済' : `${id} 段目` }));

    it('300 段の底の一致も、祖先と、見えている一番外の閉じた枝を取り違えない', () => {
        const corpus = corpusFrom(rows);
        const hits = find(corpus, '決済');
        expect(keysOf(hits)).toEqual([`n:${DEPTH}`]);
        expect(ancestorsOf(corpus, DEPTH)).toEqual(idsTo(1, DEPTH - 1).reverse());
        expect(isFolded(corpus, hits[0]!, new Set([2]))).toBe(true);
        expect(insideCounts(corpus, hits, new Set([DEPTH - 1, 150, 2]))).toEqual([{ branch: 2, count: 1, first: `n:${DEPTH}` }]);
    });
});

describe('でたらめな木と開閉 (種を固定した乱数)', () => {
    it('「中に N 件」の合計は畳まれている一致の数と同じで、札の付く枝は閉じていて見えている', () => {
        const int = seededInts(20261225);
        let folded = 0;
        for (let round = 0; round < 300; round++) {
            const size = 1 + int(12);
            const rows: DocRow[] = [];
            // 番号が文書の順 (深さ優先) になるように、親は直前のノードかその祖先から選ぶ
            const line: number[] = [];
            for (let id = 1; id <= size; id++) {
                if (id > 1) line.length = 1 + int(line.length);
                rows.push({ parent: line.at(-1) ?? null, name: int(2) === 0 ? '当たり' : 'ほか' });
                line.push(id);
            }
            const groups: DocGroup[] = idsTo(1, int(4)).map((index) => ({ id: `g${index}`, label: '当たりの枠', members: idsTo(1, size).filter(() => int(3) === 0) }));
            const corpus = corpusFrom(rows, groups);
            const hits = find(corpus, '当たり');
            const closed = new Set(idsTo(1, size).filter((id) => int(3) === 0 && rows.some((row) => row.parent === id)));
            const inside = insideCounts(corpus, hits, closed);
            const about = JSON.stringify({ parents: rows.map((row) => row.parent), hits: keysOf(hits), closed: [...closed] });

            const hidden = hits.filter((hit) => isFolded(corpus, hit, closed));
            folded += hidden.length;
            expect(inside.reduce((sum, { count }) => sum + count, 0), about).toBe(hidden.length);
            expect(new Set(inside.map(({ branch }) => branch)).size, about).toBe(inside.length);
            for (const { branch, first } of inside) {
                expect(closed.has(branch), about).toBe(true);
                expect(ancestorsOf(corpus, branch).some((id) => closed.has(id)), about).toBe(false);
                const firstInside = hidden.find((hit) => ancestorsOf(corpus, memberOf(corpus, hit, closed)).includes(branch));
                expect(first, about).toBe(firstInside?.key);
            }
        }
        expect(folded).toBeGreaterThan(100);
    });
});
