// 検索の状態の遷移 (画面に触れない部分) を確かめる: 開く、打つ、次へと前へ、行を押す、切り替え、使う人の枝の開け閉め、文書の変化、閉じる。
// 期待は要件から導く: 見える開閉は「使う人が畳んでいる枝 − (今の一致の祖先のうち、今の一致になったあとに使う人が閉じた枝を除いたもの)」。
// 今の一致が残る操作では図を動かさず (移った回数が増えない)、閉じたときは、その時点の見える開閉が使う人の開閉になる。
// 開閉が文書の初めに戻る差し替えでも、今の一致を中に持つ枝のうち、今の一致になったあとに使う人が閉じたものは閉じたまま
import { describe, expect, it } from 'vitest';
import type { Corpus, HitKey, ShownPlaces } from '../src/search/find';
import {
    changeSettings,
    closeSearch,
    currentHit,
    INITIAL_STATE,
    openSearch,
    pick,
    position,
    shownFolds,
    step,
    takeDocument,
    takeFolds,
    typeText,
    type DocumentChange,
    type SearchSettings,
    type SearchState,
    type SessionContext,
} from '../src/search/session';
import { corpusFrom, seededInts, type DocGroup, type DocRow } from './search-dom';

const sorted = (ids: Iterable<number>): number[] => [...ids].sort((a, b) => a - b);

// 1 ルート
// ├ 2 企画 ─ 3 選定★、4 法務★
// ├ 5 開発 ─ 6 Web ─ 7 着手、8 画面★
// │        └ 9 基盤 ─ 10 監視 ─ 11 通知★
// │                 └ 12 接続★
// └ 13 公開 ─ 14 告知
// ★は「決」に一致する
const ROWS: DocRow[] = [
    { parent: null, name: 'ルート' },
    { parent: 1, name: '企画' },
    { parent: 2, name: '決済の選定' },
    { parent: 2, name: '決済の法務' },
    { parent: 1, name: '開発' },
    { parent: 5, name: 'Web' },
    { parent: 6, name: '着手' },
    { parent: 6, name: '決済の画面' },
    { parent: 5, name: '基盤' },
    { parent: 9, name: '監視' },
    { parent: 10, name: '決済の通知' },
    { parent: 9, name: '決済の接続' },
    { parent: 1, name: '公開' },
    { parent: 13, name: '告知' },
];
const Q: DocGroup = { id: 'q', label: '決済の枠', members: [11, 14] };
const renamed = (id: number, name: string): DocRow[] => ROWS.map((row, index) => (index === id - 1 ? { ...row, name } : row));

const SEARCHABLE: ShownPlaces = { details: 'popover', tags: 'node' };
// inView は、画面に全体が見えている一致の鍵
const contextOf = (corpus: Corpus, inView: readonly HitKey[] = [], shown: (id: number) => ShownPlaces = () => SEARCHABLE): SessionContext => ({ corpus, shown, onScreen: (hit) => inView.includes(hit.key) });
const PLAIN = contextOf(corpusFrom(ROWS));
const GROUPED = contextOf(corpusFrom(ROWS, [Q]));
const seeing = (...inView: HitKey[]): SessionContext => contextOf(PLAIN.corpus, inView);

type Move = (state: SearchState, context: SessionContext) => SearchState;
const open = (...folded: number[]): Move => (state, context) => openSearch(state, context, folded);
const type = (text: string): Move => (state, context) => typeText(state, context, text);
const next: Move = (state, context) => step(state, context, 1);
const previous: Move = (state, context) => step(state, context, -1);
const row = (key: HitKey): Move => (state, context) => pick(state, context, key);
const settings = (change: Partial<SearchSettings>): Move => (state, context) => changeSettings(state, context, { ...state.settings, ...change });
// 使う人が枝を 1 つ閉じる、開ける。図の今の開閉から 1 つだけ変わる
const shut = (id: number): Move => (state, context) => takeFolds(state, context, [...shownFolds(state, context.corpus), id], false);
const unfold = (id: number): Move => (state, context) => takeFolds(state, context, [...shownFolds(state, context.corpus)].filter((folded) => folded !== id), false);
const setFolded = (...ids: number[]): Move => (state, context) => takeFolds(state, context, ids, false);
const wholeFolds = (...ids: number[]): Move => (state, context) => takeFolds(state, context, ids, true);
const close: Move = (state, context) => closeSearch(state, context.corpus);
// 図の開閉を変えずに開き直す
const reopen: Move = (state, context) => openSearch(state, context, shownFolds(state, context.corpus));
const documentChanged = (change: DocumentChange): Move => (state, context) => takeDocument(state, context, change);

const play = (context: SessionContext, state: SearchState, ...moves: Move[]): SearchState => moves.reduce((current, move) => move(current, context), state);
const look = (state: SearchState, { corpus }: SessionContext) => ({
    current: state.current,
    member: state.member,
    V: sorted(shownFolds(state, corpus)),
    U: sorted(state.closed),
    C: sorted(state.reclosed),
    visit: state.visit,
    keys: state.hits.map((hit) => hit.key),
    ...position(state),
});
type Look = Partial<ReturnType<typeof look>>;

const OPENED = play(PLAIN, INITIAL_STATE, open(9, 10));
const AT_3 = play(PLAIN, OPENED, type('決'));
const AT_11 = play(PLAIN, AT_3, next, next, next);
const AT_12 = play(PLAIN, AT_11, next);

describe('始めの状態', () => {
    it('閉じていて、文字はなく、切り替えは両方オン、1 度も移っていない', () => {
        expect(INITIAL_STATE).toMatchObject({ open: false, text: '', query: '', settings: { details: true, folded: true }, hits: [], current: null, member: null, visit: 0 });
        expect([...INITIAL_STATE.closed, ...INITIAL_STATE.reclosed]).toEqual([]);
        expect(currentHit(INITIAL_STATE)).toBeNull();
        expect(position(INITIAL_STATE)).toEqual({ at: null, count: 0 });
    });
});

describe('打つ、移る、枝を開け閉めする', () => {
    it.each<[string, Move[], Look]>([
        ['開いただけでは、一致も今の一致もなく、開閉は図のまま', [], { current: null, V: [9, 10], visit: 0, keys: [] }],
        ['打つと、文書の順で最初の一致へ移る (どれも画面の外)', [type('決')], { current: 'n:3', V: [9, 10], visit: 1, keys: ['n:3', 'n:4', 'n:8', 'n:11', 'n:12'] }],
        ['次へ 3 回で枝の中の枝へ移り、途中の枝が両方開く', [type('決'), next, next, next], { current: 'n:11', V: [], visit: 4 }],
        ['次も同じ枝の中なら、外側は開いたまま、内側だけ閉じ直す', [type('決'), next, next, next, next], { current: 'n:12', V: [10], visit: 5 }],
        ['最後の次は最初へ回り、開いた枝を全部閉じ直す', [type('決'), next, next, next, next, next], { current: 'n:3', V: [9, 10], visit: 6 }],
        ['最初の前は最後へ回る', [type('決'), next, next, next, next, next, previous], { current: 'n:12', V: [10], visit: 7 }],
    ])('%s', (_what, moves, expected) => {
        expect(look(play(PLAIN, OPENED, ...moves), PLAIN)).toMatchObject(expected);
    });

    it('打ったとき、画面に全体が見えている一致があれば、その中の文書の順で最初へ移る', () => {
        expect(look(play(seeing('n:4'), OPENED, type('決')), PLAIN)).toMatchObject({ current: 'n:4', V: [9, 10], visit: 1 });
        expect(play(seeing('n:12', 'n:8'), OPENED, type('決')).current).toBe('n:8');
        // 見えていても一致していなければ選ばない
        expect(play(seeing('n:7'), OPENED, type('決')).current).toBe('n:3');
    });

    it.each<[string, Move[], Look]>([
        ['使う人が今の一致の枝を閉じると、閉じたまま。今の一致は変わらず、図は動かさない', [shut(10)], { current: 'n:11', V: [10], visit: 4, C: [10] }],
        ['閉じてから次へ移ると、閉じた枝の中の今の一致から数える', [shut(10), next], { current: 'n:12', V: [10], visit: 5 }],
        ['閉じてから次へ、前へ移ると、もう一度移ったので開く', [shut(10), next, previous], { current: 'n:11', V: [], visit: 6 }],
        ['閉じてから前へ移ると、検索で開いた枝も閉じ直す', [shut(10), previous], { current: 'n:8', V: [9, 10], visit: 5, C: [] }],
        ['閉じてから同じ一致の行を押すと、また開く', [shut(10), row('n:11')], { current: 'n:11', V: [], visit: 5, C: [] }],
        ['外側の枝を閉じて、また開くと、使う人が開けた枝になる', [shut(9), unfold(9)], { current: 'n:11', V: [], visit: 4, U: [10] }],
        ['使う人が開けた枝は、ほかへ移っても閉じ直さない', [shut(9), unfold(9), row('n:3')], { current: 'n:3', V: [10], visit: 5 }],
        ['今の一致の祖先でない枝を閉じても、使う人が閉じた枝として覚える', [shut(6)], { current: 'n:11', V: [6], visit: 4, C: [6] }],
        ['全部開いたあとは、ほかへ移っても閉じ直さない (U38)', [wholeFolds(), row('n:3')], { current: 'n:3', V: [], visit: 5 }],
        ['アプリが枝を 1 つ足して渡した開閉は差で読み、一時的に開いた枝は閉じ直す (U28)', [setFolded(6), row('n:3')], { current: 'n:3', V: [6, 9, 10], visit: 5 }],
        ['初めの開閉へ戻すと、今の一致の祖先も閉じる', [wholeFolds(9, 10)], { current: 'n:11', V: [9, 10], visit: 4, C: [9, 10] }],
        ['全体の指定は、祖先でない枝も含めて、渡した開閉そのものになる', [wholeFolds(6, 9)], { current: 'n:11', V: [6, 9], U: [6, 9], C: [6, 9], visit: 4 }],
        ['閉じると、見えていた開閉が使う人の開閉になる', [close], { current: 'n:11', V: [], visit: 4, U: [] }],
        ['使う人が閉じた枝の中で検索を閉じても、枝は閉じたまま', [shut(10), close], { current: 'n:11', V: [10], visit: 4, U: [10], C: [] }],
        ['使う人が枝を閉じて検索を閉じ、開き直すと、見えていないので選び直す', [shut(10), close, reopen], { current: 'n:3', V: [10], visit: 5 }],
    ])('枝の中の枝の一致 (11) にいるとき: %s', (_what, moves, expected) => {
        expect(look(play(PLAIN, AT_11, ...moves), PLAIN)).toMatchObject(expected);
    });

    it('閉じて開き直すと、画面に見えている前の今の一致へ移る。文字と切り替えも残る (U4、U32)', () => {
        const closed = play(PLAIN, AT_11, settings({ details: false }), close);
        // 前の一致も見えていて文書の順では先でも、前の今の一致を選ぶ
        const again = play(seeing('n:3', 'n:11'), closed, reopen);
        expect(look(again, PLAIN)).toMatchObject({ current: 'n:11', V: [], visit: 5, count: 5 });
        expect(again).toMatchObject({ open: true, text: '決', settings: { details: false, folded: true } });
    });

    it.each<[string, Move[], Look]>([
        ['外側の枝を閉じると、内側は開いたままで外側だけが閉じる', [shut(9)], { V: [9], C: [9], visit: 4 }],
        ['外側を閉じて次へ移ると、次の一致は外側の枝の中なので開き、内側を閉じ直す', [shut(9), next], { current: 'n:12', V: [10] }],
        ['内側、外側の順に閉じ、外側だけ開けると、内側は閉じたまま', [shut(10), shut(9), unfold(9)], { current: 'n:11', V: [10], C: [10], U: [10] }],
        ['内側を閉じてまた開けると、どちらの枝も使う人の開閉では外側だけが閉じている', [shut(10), unfold(10)], { V: [], U: [9], C: [] }],
        ['内側を閉じて開けてからほかへ移ると、外側だけ閉じ直す', [shut(10), unfold(10), row('n:3')], { V: [9] }],
        ['外側を閉じてから検索を閉じると、外側だけが使う人の閉じた枝になる', [shut(9), close], { V: [9], U: [9], C: [] }],
        ['1 度の操作で開けた枝と閉じた枝を、両方取り込む', [shut(10), setFolded(6)], { current: 'n:11', V: [6], U: [6, 9], C: [6] }],
        ['関係のない枝を閉じて移ると、閉じたまま残る', [shut(6), next], { current: 'n:12', V: [6, 10] }],
        ['閉じた関係のない枝の中へ移ると、その枝も一時的に開く', [shut(6), previous], { current: 'n:8', V: [9, 10], U: [6, 9, 10] }],
        ['今の一致と同じ行を押すと、開閉はそのままで移った回数だけ増える', [row('n:11')], { current: 'n:11', V: [], visit: 5, U: [9, 10] }],
        ['開閉が変わらない知らせでは何も変わらない', [setFolded()], { current: 'n:11', V: [], visit: 4, U: [9, 10], C: [] }],
    ])('閉じた枝の中の閉じた枝 (11): %s', (_what, moves, expected) => {
        expect(look(play(PLAIN, AT_11, ...moves), PLAIN)).toMatchObject(expected);
    });

    it('検索の間に自分で開けた枝は、中の一致へ移ってから、ほかへ移っても開いたまま', () => {
        const state = play(PLAIN, AT_3, unfold(9));
        expect(look(state, PLAIN)).toMatchObject({ current: 'n:3', V: [10], U: [10], visit: 1 });
        expect(look(play(PLAIN, state, row('n:12'), row('n:3')), PLAIN)).toMatchObject({ V: [10], visit: 3 });
    });

    it('一致が 1 件だけのときの次へと前へは、同じ一致へもう一度移り、閉じた枝をまた開く', () => {
        const only = play(PLAIN, OPENED, type('通知'));
        expect(look(only, PLAIN)).toMatchObject({ current: 'n:11', V: [], visit: 1, at: 1, count: 1 });
        for (const move of [next, previous]) {
            expect(look(play(PLAIN, only, shut(10), move), PLAIN)).toMatchObject({ current: 'n:11', V: [], visit: 2, C: [] });
        }
    });

    it('一致がないとき、文字がないときの次へと前へは、何もしない', () => {
        for (const state of [OPENED, play(PLAIN, OPENED, type('返金'))]) {
            expect(next(state, PLAIN)).toBe(state);
            expect(previous(state, PLAIN)).toBe(state);
        }
    });

    it('一致の並びにない行を押しても何もしない', () => {
        expect(pick(AT_11, PLAIN, 'n:7')).toBe(AT_11);
        expect(pick(AT_11, PLAIN, 'g:none')).toBe(AT_11);
        expect(pick(OPENED, PLAIN, 'n:3')).toBe(OPENED);
    });

    it('件数の表示は、今の一致が並びの何番目か (1 から) と、一致の数', () => {
        expect([AT_3, AT_11, AT_12].map(position)).toEqual([{ at: 1, count: 5 }, { at: 4, count: 5 }, { at: 5, count: 5 }]);
        expect(currentHit(AT_11)).toMatchObject({ kind: 'node', key: 'n:11', id: 11 });
        expect(currentHit(OPENED)).toBeNull();
    });
});

describe('打ち直す', () => {
    it('打ち足しても今の一致が残るなら、今の一致も、移った回数も、使う人が閉じた枝も変わらない', () => {
        const before = play(PLAIN, AT_11, shut(10));
        const after = play(PLAIN, before, type('決済'));
        expect(look(after, PLAIN)).toEqual(look(before, PLAIN));
        expect(after).toMatchObject({ text: '決済', query: '決済' });
        // 残っている間は、ほかの一致が画面に見えていても移らない
        expect(play(seeing('n:3'), AT_11, type('決済')).current).toBe('n:11');
    });

    it('打ち足して今の一致が外れたら選び直し、前の一致のために開いた枝は閉じ直す', () => {
        expect(look(play(PLAIN, AT_11, type('決済の接')), PLAIN)).toMatchObject({ current: 'n:12', V: [10], visit: 5, at: 1, count: 1 });
        expect(look(play(PLAIN, AT_11, type('決済の法')), PLAIN)).toMatchObject({ current: 'n:4', V: [9, 10], visit: 5 });
    });

    it('打ち足して 0 件になったら、今の一致がなくなり、開いた枝を閉じ直す。図は動かさない', () => {
        const none = play(PLAIN, AT_11, type('決済x'));
        expect(look(none, PLAIN)).toEqual({ current: null, member: null, V: [9, 10], U: [9, 10], C: [], visit: 4, keys: [], at: null, count: 0 });
        // 文字を戻すと、打ったときと同じく選び直す
        expect(look(play(PLAIN, none, type('決済')), PLAIN)).toMatchObject({ current: 'n:3', visit: 5 });
    });

    it('前後に空白を足しただけなら、入力欄の文字だけが替わる', () => {
        for (const text of ['決 ', '\u3000決', ' 決\u3000']) expect(typeText(AT_11, PLAIN, text)).toEqual({ ...AT_11, text });
    });

    it('文字を全部消すと、一致も今の一致もなくなり、開いた枝を閉じ直す。空白だけも同じ', () => {
        for (const text of ['', ' \u3000']) {
            const empty = play(PLAIN, AT_11, type(text));
            expect(empty).toMatchObject({ open: true, text, query: '' });
            expect(look(empty, PLAIN)).toEqual({ current: null, member: null, V: [9, 10], U: [9, 10], C: [], visit: 4, keys: [], at: null, count: 0 });
        }
    });

    it('消した間に使う人が開けた枝は、そのまま残る', () => {
        expect(look(play(PLAIN, AT_11, type(''), unfold(9), type('決')), PLAIN)).toMatchObject({ current: 'n:3', V: [10] });
    });

    it('入力欄の文字はそのまま覚え、探すのは畳んだ文字', () => {
        const corpus = corpusFrom([{ parent: null, name: 'API の設計' }]);
        const state = play(contextOf(corpus), INITIAL_STATE, open(), type(' ＡＰＩ'));
        expect(state).toMatchObject({ text: ' ＡＰＩ', query: 'api', current: 'n:1' });
    });
});

describe('切り替え', () => {
    const NO_FOLDED = play(PLAIN, OPENED, settings({ folded: false }), type('決'));

    it('畳まれているノードを探さないと、使う人が畳んだ枝の中は数えない', () => {
        expect(look(NO_FOLDED, PLAIN)).toMatchObject({ current: 'n:3', keys: ['n:3', 'n:4', 'n:8'], at: 1, count: 3 });
    });

    it('検索が一時的に開いている枝の中も、畳まれているノードとして数えるので、今の一致でも外れて選び直す (U7)', () => {
        expect(look(play(PLAIN, AT_11, settings({ folded: false })), PLAIN)).toMatchObject({ current: 'n:3', V: [9, 10], visit: 5, count: 3 });
        expect(play(seeing('n:8'), AT_11, settings({ folded: false })).current).toBe('n:8');
    });

    it('切り替えても今の一致が残るなら動かさず、外れていた一致が並びに戻っても移らない', () => {
        const at8 = play(PLAIN, NO_FOLDED, row('n:8'));
        expect(look(play(PLAIN, at8, settings({ folded: true })), PLAIN)).toMatchObject({ current: 'n:8', V: [9, 10], visit: 2, at: 3, count: 5 });
        // 外れた 11 は、対象に戻しても今の一致には戻らない
        expect(look(play(PLAIN, AT_11, settings({ folded: false }), settings({ folded: true })), PLAIN)).toMatchObject({ current: 'n:3', visit: 5, count: 5 });
    });

    it('今の一致が残る切り替えは、使う人が閉じた枝も変えない', () => {
        expect(look(play(PLAIN, AT_11, shut(10), settings({ details: false })), PLAIN)).toMatchObject({ current: 'n:11', V: [10], C: [10], visit: 4 });
    });

    it('畳まれているノードを探さないとき、使う人が枝を開けると、中の一致が並びに入る。今の一致は変わらず、図も動かさない', () => {
        expect(look(play(PLAIN, NO_FOLDED, unfold(9)), PLAIN)).toMatchObject({ current: 'n:3', V: [10], visit: 1, keys: ['n:3', 'n:4', 'n:8', 'n:12'] });
    });

    it('畳まれているノードを探さないとき、使う人が今の一致の枝を閉じると、今の一致がなくなる。図は動かさない (U31)', () => {
        const lost = play(PLAIN, NO_FOLDED, row('n:8'), shut(6));
        expect(look(lost, PLAIN)).toEqual({ current: null, member: null, V: [6, 9, 10], U: [6, 9, 10], C: [], visit: 2, keys: ['n:3', 'n:4'], at: null, count: 2 });
        // その枝を開けても、勝手に今の一致には戻らない
        expect(look(play(PLAIN, lost, unfold(6)), PLAIN)).toMatchObject({ current: null, V: [9, 10], visit: 2, count: 3 });
    });

    it('畳まれているノードだけの文字は 0 件で、対象に入れると選んで移る (U53)', () => {
        const none = play(PLAIN, OPENED, settings({ folded: false }), type('通知'));
        expect(look(none, PLAIN)).toMatchObject({ current: null, V: [9, 10], visit: 0, count: 0 });
        expect(look(play(PLAIN, none, settings({ folded: true })), PLAIN)).toMatchObject({ current: 'n:11', V: [], visit: 1, count: 1 });
    });

    it('0 件のとき、使う人が枝を開けて一致が出てきても、件数だけが増え、図は動かさない', () => {
        const none = play(PLAIN, OPENED, settings({ folded: false }), type('通知'));
        expect(look(play(PLAIN, none, setFolded()), PLAIN)).toMatchObject({ current: null, V: [], visit: 0, at: null, count: 1 });
    });

    it('文字がなければ、切り替えだけが替わる', () => {
        const state = play(PLAIN, OPENED, settings({ details: false, folded: false }));
        expect(state).toEqual({ ...OPENED, settings: { details: false, folded: false } });
    });

    // 7 は詳細だけ、8 は名前と詳細、11 は閉じた枝の中の詳細だけが「決」に一致する
    const DETAILED = contextOf(
        corpusFrom(ROWS.map((entry, index) => {
            if (index + 1 === 7 || index + 1 === 8) return { ...entry, details: '決済の詳細' };
            return index + 1 === 11 ? { ...entry, name: '通知', details: '決済の詳細' } : entry;
        })),
    );

    it('詳細を探さないようにして今の一致が外れたら選び直し、名前も一致していれば動かさない', () => {
        const at7 = play(DETAILED, OPENED, type('決'), row('n:7'));
        expect(look(play(DETAILED, at7, settings({ details: false })), DETAILED)).toMatchObject({ current: 'n:3', visit: 3, keys: ['n:3', 'n:4', 'n:8', 'n:12'] });
        const at8 = play(DETAILED, at7, next);
        const without = play(DETAILED, at8, settings({ details: false }));
        expect(look(without, DETAILED)).toMatchObject({ current: 'n:8', visit: 3 });
        // 今の一致のままでも、詳細の一致は消える (吹き出しを閉じるのに使う)
        expect(currentHit(at8)).toMatchObject({ details: [{ run: 0 }] });
        expect(currentHit(without)).toMatchObject({ details: [] });
    });

    it('詳細だけの一致しかなければ、詳細を外すと 0 件で、開いた枝を閉じ直す。戻すと選び直す', () => {
        const at11 = play(DETAILED, OPENED, type('決済の詳細'), previous);
        expect(look(at11, DETAILED)).toMatchObject({ current: 'n:11', V: [], visit: 2 });
        const none = play(DETAILED, at11, settings({ details: false }));
        expect(look(none, DETAILED)).toMatchObject({ current: null, member: null, V: [9, 10], visit: 2, keys: [] });
        expect(look(play(DETAILED, none, settings({ details: true })), DETAILED)).toMatchObject({ current: 'n:7', visit: 3 });
    });

    it('両方の切り替えを外すと、見えているノードの名前だけを探す', () => {
        const state = play(DETAILED, OPENED, settings({ details: false, folded: false }), type('決'));
        expect(look(state, DETAILED)).toMatchObject({ keys: ['n:3', 'n:4', 'n:8'], current: 'n:3' });
        expect(look(play(DETAILED, state, settings({ details: true, folded: true })), DETAILED)).toMatchObject({ keys: ['n:3', 'n:4', 'n:7', 'n:8', 'n:11', 'n:12'], current: 'n:3', visit: 1 });
    });

    it('文書が出さないと決めた詳細は、詳細を探すときも数えない', () => {
        const hidden = contextOf(DETAILED.corpus, [], (id) => (id === 7 ? { details: 'none', tags: 'none' } : SEARCHABLE));
        expect(play(hidden, OPENED, type('決')).hits.map((hit) => hit.key)).toEqual(['n:3', 'n:4', 'n:8', 'n:11', 'n:12']);
    });
});

describe('今の一致がないとき', () => {
    // 今の一致の名前が変わって一致しなくなったあと
    const without11 = corpusFrom(renamed(11, '通知'));
    const LOST = takeDocument(AT_11, contextOf(without11), { kind: 'kept' });

    it('次へは打ったときと同じ決まりで選び、前へは最後の一致へ移る (U30)', () => {
        expect(look(LOST, PLAIN)).toMatchObject({ current: null, visit: 4, keys: ['n:3', 'n:4', 'n:8', 'n:12'] });
        expect(look(play(contextOf(without11), LOST, next), PLAIN)).toMatchObject({ current: 'n:3', visit: 5 });
        expect(play(contextOf(without11, ['n:8']), LOST, next).current).toBe('n:8');
        expect(look(play(contextOf(without11, ['n:3']), LOST, previous), PLAIN)).toMatchObject({ current: 'n:12', V: [10], visit: 5 });
    });

    it('行を押すとそこへ移り、切り替えを変えると選び直す (U53)', () => {
        expect(look(play(contextOf(without11), LOST, row('n:4')), PLAIN)).toMatchObject({ current: 'n:4', visit: 5 });
        expect(look(play(contextOf(without11), LOST, settings({ details: false })), PLAIN)).toMatchObject({ current: 'n:3', visit: 5 });
    });

    it('空白を足しただけでは選び直さず、文字を変えると選び直す', () => {
        expect(look(play(contextOf(without11), LOST, type('決 ')), PLAIN)).toMatchObject({ current: null, visit: 4 });
        expect(look(play(contextOf(without11), LOST, type('決済')), PLAIN)).toMatchObject({ current: 'n:3', visit: 5 });
    });

    it('閉じても何も変わらず、件数は覚えない', () => {
        expect(look(play(contextOf(without11), LOST, close), PLAIN)).toMatchObject({ current: null, member: null, V: [9, 10], visit: 4 });
    });
});

describe('グループへ移る', () => {
    const AT_Q = play(GROUPED, INITIAL_STATE, open(9, 10), type('決'), row('g:q'));

    it('一部のメンバーが見えていれば、見えている最初のメンバーへ移り、枝は開かない (U43)', () => {
        expect(look(AT_Q, GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [9, 10], visit: 2, keys: ['n:3', 'n:4', 'n:8', 'g:q', 'n:11', 'n:12'], at: 4 });
        expect(currentHit(AT_Q)).toMatchObject({ kind: 'group', group: 'q' });
    });

    it('使う人がそのメンバーの枝を閉じても、別のメンバーの枝は勝手に開かない', () => {
        expect(look(play(GROUPED, AT_Q, shut(13)), GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [9, 10, 13], visit: 2 });
    });

    it('全部のメンバーが閉じた枝の中なら、最初のメンバーへ移り、その枝だけを開く', () => {
        expect(look(play(GROUPED, AT_Q, shut(13), row('g:q')), GROUPED)).toMatchObject({ current: 'g:q', member: 11, V: [13], visit: 3 });
        const fromStart = play(GROUPED, INITIAL_STATE, open(9, 10, 13), type('決'), next, next, next);
        expect(look(fromStart, GROUPED)).toMatchObject({ current: 'g:q', member: 11, V: [13] });
        expect(look(play(GROUPED, fromStart, next), GROUPED)).toMatchObject({ current: 'n:11', V: [13] });
        expect(look(play(GROUPED, fromStart, previous), GROUPED)).toMatchObject({ current: 'n:8', V: [9, 10, 13] });
    });

    it('使う人がほかのメンバーの枝を開けても、移る先のメンバーは替わらない', () => {
        expect(look(play(GROUPED, AT_Q, setFolded()), GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [], visit: 2 });
        expect(look(play(GROUPED, AT_Q, setFolded(), next, previous), GROUPED)).toMatchObject({ current: 'g:q', member: 11 });
    });

    it('畳まれているノードを探さないとき、全部のメンバーが畳まれたグループは対象に入らない (U6)', () => {
        const state = play(GROUPED, AT_Q, settings({ folded: false }));
        expect(look(state, GROUPED)).toMatchObject({ current: 'g:q', visit: 2, keys: ['n:3', 'n:4', 'n:8', 'g:q'] });
        expect(look(play(GROUPED, state, shut(13)), GROUPED)).toMatchObject({ current: null, member: null, V: [9, 10, 13], visit: 2, keys: ['n:3', 'n:4', 'n:8'] });
        expect(look(play(GROUPED, AT_Q, shut(13), settings({ folded: false })), GROUPED)).toMatchObject({ current: 'n:3', keys: ['n:3', 'n:4', 'n:8'] });
    });

    it('移る先の枝を開いたまま対象から外れたら、今の一致がなくなり、検索で開いた枝は閉じ直す (U31)', () => {
        // 全部が閉じた枝の中のグループへ移って 9 と 10 を開き、使う人が 13 を開けてから、畳まれているノードを外す
        const state = play(GROUPED, INITIAL_STATE, open(9, 10, 13), type('決'), row('g:q'), unfold(13), settings({ folded: false }));
        expect(look(state, GROUPED)).toMatchObject({ current: 'g:q', member: 11, V: [], U: [9, 10], visit: 2 });
        expect(look(play(GROUPED, state, shut(13)), GROUPED)).toMatchObject({ current: null, member: null, V: [9, 10, 13], visit: 2 });
    });

    it('検索が一時的に開いた枝の中のメンバーは、見えているメンバーに数えない', () => {
        // 11 にいる間は 9 と 10 が開いているが、使う人の開閉では畳まれている
        expect(look(play(GROUPED, AT_Q, next, previous), GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [9, 10], visit: 4 });
    });

    it('枠の名前の全部が画面に見えていれば、打ったときに選ぶ', () => {
        const context = contextOf(GROUPED.corpus, ['g:q', 'n:12']);
        expect(look(play(context, INITIAL_STATE, open(9, 10), type('決')), GROUPED)).toMatchObject({ current: 'g:q', member: 14 });
    });

    it('閉じると、移る先のメンバーまでの枝だけが開いて残る', () => {
        expect(look(play(GROUPED, AT_Q, shut(13), row('g:q'), close), GROUPED)).toMatchObject({ current: 'g:q', V: [13], U: [13] });
    });
});

describe('検索の間に文書が変わる', () => {
    const same = (ids: Iterable<number>): number[] => [...ids];
    const carried = (carry: (ids: Iterable<number>) => number[], before = PLAIN.corpus): DocumentChange => ({ kind: 'carried', before, carry });
    // 11 を消した文書。10 は子がなくなり、12 からの番号が 1 つ減る
    const CUT = contextOf(corpusFrom(ROWS.filter((_, index) => index !== 10).map((entry) => (entry.parent === 13 ? { ...entry, parent: 12 } : entry))));
    const minus11 = (ids: Iterable<number>): number[] => [...ids].flatMap((id) => (id === 11 ? [] : [id > 11 ? id - 1 : id]));
    // 3 の前に葉を 1 つ足した文書。3 からの番号が 1 つ増える
    const plus1 = (ids: Iterable<number>): number[] => [...ids].map((id) => (id >= 3 ? id + 1 : id));
    const grown = (name: string): DocRow[] => [...ROWS.slice(0, 2), { parent: 2, name }, ...ROWS.slice(2).map((entry) => ({ ...entry, parent: entry.parent === null ? null : (plus1([entry.parent])[0] ?? null) }))];
    const GROWN = contextOf(corpusFrom(grown('新しいノード')));
    // 14 が 11 と同じ名前の文書
    const TWINS = contextOf(corpusFrom(renamed(14, '決済の通知')));
    const GONE_11 = contextOf(corpusFrom(renamed(11, '通知')));

    it.each<[string, SearchState, SessionContext, DocumentChange, Look]>([
        ['開閉が引き継がれ、今の一致が残る', AT_11, PLAIN, { kind: 'kept' }, { current: 'n:11', member: 11, U: [9, 10], C: [], V: [], visit: 4 }],
        ['開閉が引き継がれ、今の一致の名前が変わったが、まだ一致する', AT_11, contextOf(corpusFrom(renamed(11, '決算の通知'))), { kind: 'kept' }, { current: 'n:11', V: [], visit: 4, count: 5 }],
        ['開閉が引き継がれ、使う人が閉じた枝も覚えている', play(PLAIN, AT_11, shut(10)), PLAIN, { kind: 'kept' }, { current: 'n:11', C: [10], V: [10], visit: 4 }],
        ['開閉が引き継がれ、今の一致が一致しなくなったら、枝を閉じ直す', AT_11, GONE_11, { kind: 'kept' }, { current: null, member: null, V: [9, 10], C: [], visit: 4, at: null, count: 4 }],
        ['開閉が初めに戻り、番号と名前が同じノードが残る', AT_11, PLAIN, { kind: 'reset', before: PLAIN.corpus, folded: [6, 9] }, { current: 'n:11', member: 11, U: [6, 9], C: [], V: [6], visit: 4 }],
        ['開閉が初めに戻っても、今の一致を中に持つ枝を使う人が閉じていれば、その枝は閉じたまま (U81)', play(PLAIN, AT_11, shut(10)), PLAIN, { kind: 'reset', before: PLAIN.corpus, folded: [9, 10] }, { current: 'n:11', U: [9, 10], C: [10], V: [10], visit: 4 }],
        ['開閉が初めに戻り、同じ番号が別の名前のノード (一致はする)', AT_11, contextOf(corpusFrom(renamed(11, '決算の通知'))), { kind: 'reset', before: PLAIN.corpus, folded: [6, 9] }, { current: null, member: null, V: [6, 9], visit: 4, count: 5 }],
        ['開閉が初めに戻り、番号だけが 1 つずつずれたら、同じ名前のノードを今の一致のままにする (U8)', AT_11, GROWN, { kind: 'reset', before: PLAIN.corpus, folded: [7, 10] }, { current: 'n:12', member: 12, U: [7, 10], C: [], V: [7], visit: 4, at: 4, count: 5 }],
        // 新しい番号の 6 は「開発」で、今の一致の祖先
        ['番号だけがずれたとき、新しい文書で今の一致の祖先になる枝は一時的に開く', AT_11, GROWN, { kind: 'reset', before: PLAIN.corpus, folded: [6, 10] }, { current: 'n:12', U: [6, 10], C: [], V: [], visit: 4 }],
        ['番号がずれても、使う人が閉じた枝を同じ名前で見つけて、閉じたままにする (U104)', play(PLAIN, AT_11, shut(10)), GROWN, { kind: 'reset', before: PLAIN.corpus, folded: [10, 11] }, { current: 'n:12', U: [10, 11], C: [11], V: [11], visit: 4 }],
        ['番号がずれ、新しい文書に同じ名前のノードが 2 つあれば、どちらか決められないので今の一致をなくす', AT_11, contextOf(corpusFrom(grown('決済の通知'))), { kind: 'reset', before: PLAIN.corpus, folded: [6, 10] }, { current: null, member: null, U: [6, 10], V: [6, 10], visit: 4, count: 6 }],
        ['番号がずれ、前の文書に同じ名前のノードが 2 つあれば、新しい文書に 1 つでも今の一致をなくす', play(TWINS, AT_11, row('n:11')), GROWN, { kind: 'reset', before: TWINS.corpus, folded: [10] }, { current: null, member: null, V: [10], visit: 5 }],
        ['番号も名前も同じノードがあれば、ほかに同じ名前のノードがあってもそれ', play(TWINS, AT_11, row('n:11')), TWINS, { kind: 'reset', before: TWINS.corpus, folded: [10] }, { current: 'n:11', member: 11, V: [], visit: 5 }],
        ['開閉が初めに戻り、同じ番号のノードがない', AT_12, contextOf(corpusFrom(ROWS.slice(0, 4))), { kind: 'reset', before: PLAIN.corpus, folded: [] }, { current: null, member: null, V: [], visit: 5, keys: ['n:3', 'n:4'] }],
        ['書き換えで番号が 1 つずつずれる', AT_11, GROWN, carried(plus1), { current: 'n:12', member: 12, U: [10, 11], C: [], V: [], visit: 4, at: 4, count: 5 }],
        ['使う人が枝を閉じたあと、書き換えで番号が 1 つずつずれる', play(PLAIN, AT_11, shut(10)), GROWN, carried(plus1), { current: 'n:12', U: [10, 11], C: [11], V: [11], visit: 4 }],
        ['書き換えで、開いた枝の中の今の一致が一致しなくなったら、枝は開いたまま残す (U45)', AT_11, GONE_11, carried(same), { current: null, member: null, U: [], C: [], V: [], visit: 4, count: 4 }],
        ['書き換えで、枝の外の今の一致が一致しなくなったら、開閉は変わらない', AT_3, contextOf(corpusFrom(renamed(3, '選定'))), carried(same), { current: null, U: [9, 10], V: [9, 10], visit: 1, count: 4 }],
        ['書き換えで今の一致が消えたら、枝は開いたまま残し、子のなくなった枝は外す', AT_11, CUT, carried(minus11), { current: null, member: null, U: [], V: [], visit: 4 }],
        ['書き換えで今の一致でないノードが消えたら、番号がずれた同じノードのまま、子のなくなった枝は外す', AT_12, CUT, carried(minus11), { current: 'n:11', member: 11, U: [9], V: [], visit: 5 }],
    ])('%s', (_what, state, context, change, expected) => {
        expect(look(takeDocument(state, context, change), context)).toMatchObject(expected);
    });

    describe('使う人が枝を閉じたあとで、開閉が文書の初めに戻る差し替えが来る (U81、U104、U105)', () => {
        const reset = (before: SessionContext, ...folded: number[]): DocumentChange => ({ kind: 'reset', before: before.corpus, folded });
        const SHUT_10 = play(PLAIN, AT_11, shut(10));
        // 10 と同じ名前のノードが、もう 1 つある文書
        const TWIN_BRANCHES = contextOf(corpusFrom(renamed(14, '監視')));
        // 今の一致 (11) が、10 の中から 6 の中の 7 へ移った文書。枝の番号と名前は変わらない
        const MOVED = contextOf(corpusFrom(ROWS.map((entry, index) => ({ ...entry, name: ({ 7: '決済の通知', 11: '着手' } as Record<number, DocRow['name']>)[index + 1] ?? entry.name }))));

        it.each<[string, SearchState, SessionContext, DocumentChange, Look]>([
            ['文書の初めには開いている枝でも、閉じたまま', SHUT_10, PLAIN, reset(PLAIN), { V: [10], C: [10] }],
            ['内側と外側の両方を閉じていれば、両方とも閉じたまま', play(PLAIN, AT_11, shut(10), shut(9)), PLAIN, reset(PLAIN), { V: [9, 10] }],
            ['外側だけを閉じていれば、初めに閉じている内側は、今の一致まで開いたまま', play(PLAIN, AT_11, shut(9)), PLAIN, reset(PLAIN, 10), { V: [9] }],
            ['今の一致を中に持たない枝は、使う人が閉じていても、初めの開いた形に戻る', play(PLAIN, AT_11, shut(6)), PLAIN, reset(PLAIN, 9, 10), { V: [], C: [] }],
            ['今の一致を中に持たない枝は、使う人が開けていても、初めの閉じた形に戻る', play(PLAIN, AT_11, setFolded(13), shut(10), unfold(13)), PLAIN, reset(PLAIN, 13), { V: [10, 13] }],
            ['今の一致を中に持つ枝だけが閉じたままで、同じときに閉じたほかの枝は初めに戻る', play(PLAIN, AT_11, shut(6), shut(10), shut(2)), PLAIN, reset(PLAIN, 9), { V: [10], C: [10] }],
            ['閉じてからまた開けた枝は、開いたまま', play(PLAIN, AT_11, shut(10), unfold(10)), PLAIN, reset(PLAIN, 9, 10), { V: [], C: [] }],
            ['閉じたあとで、もう一度その一致へ移って開いた枝は、開いたまま', play(PLAIN, AT_11, shut(10), next, previous), PLAIN, reset(PLAIN, 9, 10), { V: [], visit: 6 }],
            ['番号がずれ、新しい文書に同じ名前のノードが 2 つあれば、どの枝か決められないので、初めの開閉に従う', SHUT_10, contextOf(corpusFrom(grown('監視'))), reset(PLAIN), { current: 'n:12', V: [], C: [] }],
            ['番号がずれ、前の文書に同じ名前のノードが 2 つあれば、新しい文書に 1 つでも初めの開閉に従う', play(TWIN_BRANCHES, AT_11, shut(10)), GROWN, reset(TWIN_BRANCHES), { current: 'n:12', V: [], C: [] }],
            ['番号も名前も同じ枝があれば、ほかに同じ名前のノードがあってもそれを閉じたままにする', play(TWIN_BRANCHES, AT_11, shut(10)), TWIN_BRANCHES, reset(TWIN_BRANCHES), { V: [10] }],
            ['枝の名前が変わっていれば、同じ枝とみなさず、初めの開閉に従う', SHUT_10, contextOf(corpusFrom(renamed(10, '見張り'))), reset(PLAIN), { V: [], C: [] }],
            ['今の一致が別の枝へ移れば、前にいた枝は、使う人が閉じていても、初めの開閉に従う', SHUT_10, MOVED, reset(PLAIN), { current: 'n:7', member: 7, V: [], C: [] }],
            ['今の一致の移った先の枝は、使う人が前に閉じていても、初めの開閉に従う', play(PLAIN, AT_11, shut(10), shut(6)), MOVED, reset(PLAIN), { current: 'n:7', member: 7, V: [], C: [] }],
            ['今の一致がなくなれば、枝の中に今の一致がないので、初めの開閉に従う', SHUT_10, GONE_11, reset(PLAIN, 9), { current: null, member: null, V: [9], C: [] }],
        ])('%s', (_what, state, context, change, expected) => {
            expect(look(takeDocument(state, context, change), context)).toMatchObject({ current: 'n:11', visit: 4, ...expected });
        });

        it('2 回続けて差し替わっても、番号がずれて戻っても、閉じたまま', () => {
            const once = takeDocument(SHUT_10, GROWN, reset(PLAIN, 10, 11));
            expect(look(takeDocument(once, GROWN, reset(GROWN)), GROWN)).toMatchObject({ current: 'n:12', V: [11], visit: 4 });
            expect(look(takeDocument(once, PLAIN, reset(GROWN)), PLAIN)).toMatchObject({ current: 'n:11', V: [10], visit: 4 });
        });

        it('開閉が引き継がれる差し替えや書き換えのあとに来ても、閉じたまま', () => {
            const kept = takeDocument(SHUT_10, PLAIN, { kind: 'kept' });
            expect(look(takeDocument(kept, PLAIN, reset(PLAIN)), PLAIN)).toMatchObject({ current: 'n:11', V: [10] });
            const rewritten = takeDocument(SHUT_10, GROWN, carried(plus1));
            expect(look(takeDocument(rewritten, GROWN, reset(GROWN)), GROWN)).toMatchObject({ current: 'n:12', V: [11] });
        });

        it('その一致へもう一度移ると開き、ほかへ移ると、使う人が閉じた枝として閉じ直す', () => {
            for (const [context, change, key, branch] of [[PLAIN, reset(PLAIN), 'n:11', 10], [GROWN, reset(PLAIN), 'n:12', 11]] as const) {
                const state = takeDocument(SHUT_10, context, change);
                const again = play(context, state, row(key));
                expect(look(again, context), key).toMatchObject({ current: key, V: [], visit: 5 });
                expect(look(play(context, state, next, previous), context), key).toMatchObject({ current: key, V: [], visit: 6 });
                expect(look(play(context, again, next), context), key).toMatchObject({ V: [branch] });
            }
        });

        it('閉じたまま残った枝は、使う人が開けられ、検索を閉じても閉じたまま', () => {
            const state = takeDocument(SHUT_10, PLAIN, reset(PLAIN, 9));
            expect(look(state, PLAIN)).toMatchObject({ V: [10] });
            expect(look(play(PLAIN, state, unfold(10)), PLAIN)).toMatchObject({ current: 'n:11', V: [], visit: 4 });
            expect(look(play(PLAIN, state, close), PLAIN)).toMatchObject({ V: [10], U: [10] });
        });

        it('今の一致がグループなら、移る先のメンバーを中に持つ枝だけが閉じたまま', () => {
            const state = play(GROUPED, INITIAL_STATE, open(), type('決'), row('g:q'), shut(6), shut(10));
            expect(look(state, GROUPED)).toMatchObject({ current: 'g:q', member: 11, V: [6, 10] });
            expect(look(takeDocument(state, GROUPED, reset(GROUPED)), GROUPED)).toMatchObject({ current: 'g:q', member: 11, V: [10], visit: 2 });
        });
    });

    // 編集の層の写し方は、付け替えたノードを、消えて足されたものとみなす (写した番号に入らない)
    describe('今の一致のノードをほかの親へ付け替える (U117)', () => {
        const entry = (id: number): DocRow => ROWS[id - 1] as DocRow;
        // 11 を「公開」の最後の子にした文書。12 からの番号が 1 つ減り、付け替えたものは 14 になる
        const movedTo13 = (last: string): DocRow[] => [...ROWS.slice(0, 10), entry(12), entry(13), { parent: 12, name: last }, { parent: 12, name: '決済の通知' }];
        // 「監視」を中の 11 ごと「公開」の最後の子にした文書
        const BRANCH: DocRow[] = [...ROWS.slice(0, 9), entry(12), entry(13), { parent: 11, name: '告知' }, { parent: 11, name: '監視' }, { parent: 13, name: '決済の通知' }];
        const minusBranch = (ids: Iterable<number>): number[] => [...ids].flatMap((id) => (id === 10 || id === 11 ? [] : [id > 11 ? id - 2 : id]));

        it.each<[string, DocRow[], (ids: Iterable<number>) => number[]]>([
            ['そのノードだけ', movedTo13('告知'), minus11],
            ['そのノードを中に持つ枝ごと', BRANCH, minusBranch],
        ])('付け替えたあとのノードを今の一致のままにし、図は動かさない: %s', (_what, rows, carry) => {
            const context = contextOf(corpusFrom(rows));
            expect(look(takeDocument(AT_11, context, carried(carry)), context)).toMatchObject({ current: 'n:14', member: 14, visit: 4, at: 5, count: 5 });
        });

        it('同じ名前のノードがほかにもあれば今の一致をなくし、件数だけ出す。同じ名前の片方を消したときも、残ったほうへは移らない', () => {
            const at11 = play(TWINS, AT_11, row('n:11'));
            for (const rows of [movedTo13('決済の通知'), movedTo13('決済の通知').slice(0, -1)]) {
                const context = contextOf(corpusFrom(rows));
                expect(look(takeDocument(at11, context, carried(minus11, TWINS.corpus)), context), `${rows.length} 行`).toMatchObject({ current: null, member: null, visit: 5, at: null, count: rows.length === 14 ? 6 : 5 });
            }
        });
    });

    it('使う人が閉じた枝の中の今の一致が、書き換えで一致しなくなったら、閉じたまま残す (U45)', () => {
        const state = play(PLAIN, AT_11, shut(10));
        expect(look(takeDocument(state, GONE_11, carried(same)), GONE_11)).toMatchObject({ current: null, U: [10], V: [10], C: [] });
    });

    it('書き換えで一致しなくなったあと、次へ移っても、残した枝は閉じ直さない', () => {
        const state = play(GONE_11, takeDocument(AT_11, GONE_11, carried(same)), next, next);
        expect(look(state, GONE_11)).toMatchObject({ current: 'n:4', V: [], visit: 6 });
    });

    it('開閉が初めに戻るとき、子のない番号は使う人の開閉に入れない', () => {
        expect(look(takeDocument(AT_11, CUT, { kind: 'reset', before: PLAIN.corpus, folded: [9, 10] }), CUT).U).toEqual([9]);
    });

    it('今の一致がなければ、文書が変わっても選ばず、件数だけが変わる', () => {
        const none = play(PLAIN, OPENED, type('決算'));
        const changed = contextOf(corpusFrom(renamed(11, '決算の通知')), ['n:11']);
        for (const change of [{ kind: 'kept' }, { kind: 'reset', before: PLAIN.corpus, folded: [9, 10] }, carried(same)] satisfies DocumentChange[]) {
            expect(look(takeDocument(none, changed, change), changed), change.kind).toMatchObject({ current: null, V: [9, 10], visit: 0, at: null, count: 1 });
        }
    });

    it('文字がなければ、開閉だけを引き継ぐ', () => {
        expect(look(takeDocument(OPENED, GROWN, carried(plus1)), GROWN)).toMatchObject({ current: null, U: [10, 11], V: [10, 11], keys: [] });
        expect(look(takeDocument(OPENED, PLAIN, { kind: 'reset', before: PLAIN.corpus, folded: [6] }), PLAIN)).toMatchObject({ U: [6], V: [6], keys: [] });
    });

    it('畳まれているノードを探さないときは、新しい開閉で数え直す', () => {
        const state = play(PLAIN, OPENED, settings({ folded: false }), type('決'));
        const changed = takeDocument(state, PLAIN, { kind: 'reset', before: PLAIN.corpus, folded: [2, 9] });
        expect(look(changed, PLAIN)).toMatchObject({ current: null, V: [2, 9], visit: 1, keys: ['n:8'] });
        expect(look(takeDocument(state, PLAIN, { kind: 'reset', before: PLAIN.corpus, folded: [] }), PLAIN)).toMatchObject({ current: 'n:3', visit: 1, count: 5 });
    });

    describe('今の一致がグループのとき', () => {
        const AT_Q = play(GROUPED, INITIAL_STATE, open(9, 10), type('決'), row('g:q'));
        const WITHOUT_14 = contextOf(corpusFrom(ROWS.slice(0, 13), [{ ...Q, members: [11] }]));
        const minus14 = (ids: Iterable<number>): number[] => [...ids].filter((id) => id !== 14);

        it('同じ id のグループが一致していれば、今の一致も移る先のメンバーもそのまま', () => {
            expect(look(takeDocument(AT_Q, GROUPED, { kind: 'kept' }), GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [9, 10], visit: 2 });
            expect(look(takeDocument(AT_Q, GROUPED, { kind: 'reset', before: GROUPED.corpus, folded: [13] }), GROUPED)).toMatchObject({ current: 'g:q', member: 14, U: [13], V: [], visit: 2 });
        });

        it('枠の名前が変わって一致しなくなったら、今の一致がなくなる', () => {
            const context = contextOf(corpusFrom(ROWS, [{ ...Q, label: '枠' }]));
            for (const change of [{ kind: 'kept' }, carried(same, GROUPED.corpus)] satisfies DocumentChange[]) {
                expect(look(takeDocument(AT_Q, context, change), context), change.kind).toMatchObject({ current: null, member: null, V: [9, 10], visit: 2 });
            }
        });

        it('書き換えで番号がずれたら、移る先のメンバーも写す', () => {
            const context = contextOf(corpusFrom(grown('新しいノード'), [{ ...Q, members: [12, 15] }]));
            expect(look(takeDocument(AT_Q, context, carried(plus1, GROUPED.corpus)), context)).toMatchObject({ current: 'g:q', member: 15, V: [10, 11], visit: 2 });
        });

        it('開閉が初めに戻って番号がずれたら、移る先は同じ名前のメンバーのまま。メンバーでなくなっていれば選び直す', () => {
            const change: DocumentChange = { kind: 'reset', before: GROUPED.corpus, folded: [10, 11] };
            const context = contextOf(corpusFrom(grown('新しいノード'), [{ ...Q, members: [8, 12, 15] }]));
            expect(look(takeDocument(AT_Q, context, change), context)).toMatchObject({ current: 'g:q', member: 15, V: [10, 11], visit: 2 });
            const without15 = contextOf(corpusFrom(grown('新しいノード'), [{ ...Q, members: [8, 12] }]));
            expect(look(takeDocument(AT_Q, without15, change), without15)).toMatchObject({ current: 'g:q', member: 8, V: [10, 11], visit: 2 });
        });

        it('書き換えで移る先のメンバーが消えたら、残ったメンバーから選び直す。移った回数は変わらない', () => {
            expect(look(takeDocument(AT_Q, WITHOUT_14, carried(minus14, GROUPED.corpus)), WITHOUT_14)).toMatchObject({ current: 'g:q', member: 11, U: [9, 10], visit: 2 });
        });

        it('今の一致になったあとに使う人が閉じた枝は、書き換えで移る先が替わって祖先になっても、閉じたまま', () => {
            const state = play(GROUPED, AT_Q, setFolded(), shut(10));
            expect(look(state, GROUPED)).toMatchObject({ current: 'g:q', member: 14, V: [10], U: [10], C: [10] });
            expect(look(takeDocument(state, WITHOUT_14, carried(minus14, GROUPED.corpus)), WITHOUT_14)).toMatchObject({ current: 'g:q', member: 11, V: [10], U: [10], C: [10], visit: 2 });
        });
    });
});

describe('閉じている間', () => {
    const CLOSED = play(PLAIN, AT_11, close);

    it('どの操作も同じ値を返し、開いているときに開く操作と、閉じているときに閉じる操作も同じ', () => {
        for (const state of [INITIAL_STATE, CLOSED]) {
            for (const move of [type('決済'), type(''), next, previous, row('n:3'), settings({ folded: false }), setFolded(6), wholeFolds(), close]) expect(move(state, PLAIN)).toBe(state);
        }
        for (const state of [OPENED, AT_11]) expect(play(PLAIN, state, open(6))).toBe(state);
    });

    it('文書が変わると、前の今の一致だけを忘れ、開き直すと選び直す (U54)', () => {
        for (const change of [{ kind: 'kept' }, { kind: 'reset', before: PLAIN.corpus, folded: [9] }] satisfies DocumentChange[]) {
            const changed = takeDocument(CLOSED, PLAIN, change);
            expect(changed, change.kind).toEqual({ ...CLOSED, current: null, member: null });
            // 前の今の一致が画面に見えていても、文書の順で先に見えているものを選ぶ
            expect(look(play(seeing('n:8', 'n:11'), changed, open(9)), PLAIN), change.kind).toMatchObject({ current: 'n:8', V: [9], visit: 5 });
        }
        expect(takeDocument(INITIAL_STATE, PLAIN, { kind: 'kept' })).toEqual(INITIAL_STATE);
    });

    it('閉じている間に使う人が変えた開閉で開き直す', () => {
        expect(look(play(PLAIN, CLOSED, open(2, 6)), PLAIN)).toMatchObject({ current: 'n:3', U: [2, 6], V: [6], visit: 5 });
        // 前の今の一致が画面に見えていれば、そこへ移る
        expect(look(play(seeing('n:11'), CLOSED, open(2, 6)), PLAIN)).toMatchObject({ current: 'n:11', V: [2, 6], visit: 5 });
    });

    it('文字を消して閉じたら、開き直しても文字なしで、どこへも移らない', () => {
        const again = play(PLAIN, AT_11, type(''), close, reopen);
        expect(look(again, PLAIN)).toMatchObject({ current: null, V: [9, 10], visit: 4, keys: [] });
        expect(again.text).toBe('');
    });

    it('一致のないまま開き直すと 0 件で、どこへも移らない', () => {
        expect(look(play(PLAIN, OPENED, type('返金'), close, reopen), PLAIN)).toMatchObject({ current: null, visit: 0, at: null, count: 0 });
    });

    it('前の今の一致が見えていても、畳まれているノードを探さない設定で畳まれていれば選ばない', () => {
        const state = play(PLAIN, OPENED, type('決'), settings({ folded: false }), row('n:8'), close);
        expect(look(play(seeing('n:8'), state, open(6)), PLAIN)).toMatchObject({ current: 'n:3', keys: ['n:3', 'n:4', 'n:11', 'n:12'] });
    });

    it('同じ文字を打ち直しても何も変わらない', () => {
        const again = play(seeing('n:11'), CLOSED, reopen);
        expect(play(PLAIN, again, type('決'))).toEqual(again);
    });

    it('空の文書でも、開いて打って閉じられる', () => {
        const empty = contextOf({ nodes: [], groups: [] });
        const state = play(empty, INITIAL_STATE, open(), type('決'), next, previous);
        expect(look(state, empty)).toMatchObject({ current: null, V: [], visit: 0, at: null, count: 0 });
        expect(play(empty, state, close).open).toBe(false);
    });
});

describe('渡した値', () => {
    it('図の開閉は 1 回しか読めない並びでもよく、あとで変わっても状態は変わらない', () => {
        expect(look(openSearch(INITIAL_STATE, PLAIN, [9, 10].values()), PLAIN)).toMatchObject({ U: [9, 10] });
        expect(look(takeFolds(AT_11, PLAIN, [10].values(), false), PLAIN)).toMatchObject({ V: [10], C: [10] });
        const folds = new Set([9, 10]);
        const state = openSearch(INITIAL_STATE, PLAIN, folds);
        folds.clear();
        expect(look(state, PLAIN)).toMatchObject({ U: [9, 10], V: [9, 10] });
        shownFolds(state, PLAIN.corpus).clear();
        expect(look(state, PLAIN)).toMatchObject({ U: [9, 10], V: [9, 10] });
    });
});

// ここから乱数の試験。見える開閉、対象の一致、今の一致を、要件の文から試験の側で別に数え、状態と比べる。
// 木の祖先、畳まれているか、一致するかも、検索の実装を使わずに、手で持つ文書から求める
interface Paper {
    parents: Array<number | null>;
    names: string[];
    details: Array<string | null>;
    groups: Array<{ id: string; label: string; members: number[] }>;
}
interface Found {
    key: HitKey;
    members: number[];
}
type Carry = (ids: Iterable<number>) => number[];

const above = (paper: Paper, id: number): number[] => {
    const parent = paper.parents[id - 1] ?? null;
    return parent === null ? [] : [parent, ...above(paper, parent)];
};
const isVisible = (paper: Paper, id: number, closed: ReadonlySet<number>): boolean => !above(paper, id).some((ancestor) => closed.has(ancestor));
const branchesOf = (paper: Paper): number[] => sorted(new Set(paper.parents.filter((parent) => parent !== null)));

function foundIn(paper: Paper, text: string, { details, folded }: SearchSettings, user: ReadonlySet<number>): Found[] {
    const query = text.trim();
    if (query === '') return [];
    return paper.names
        .flatMap((name, index): Found[] => {
            const id = index + 1;
            const frames = paper.groups.filter((group) => group.members[0] === id && group.label.includes(query)).map((group) => ({ key: `g:${group.id}`, members: group.members }));
            const matched = name.includes(query) || (details && (paper.details[index]?.includes(query) ?? false));
            return matched ? [...frames, { key: `n:${id}`, members: [id] }] : frames;
        })
        .filter((hit) => folded || hit.members.some((id) => isVisible(paper, id, user)));
}

// 差し替えの前とあとで同じノード: 番号と名前が同じもの。なければ、前にもあとにも 1 つしかない同じ名前のもの
function sameNode(before: Paper, after: Paper, id: number): number | null {
    const name = before.names[id - 1];
    if (name === after.names[id - 1]) return id;
    const places = (paper: Paper): number[] => paper.names.flatMap((other, index) => (other === name ? [index + 1] : []));
    return places(before).length === 1 && places(after).length === 1 ? (places(after)[0] ?? null) : null;
}

class Walk {
    private readonly int: (max: number) => number;
    private serial = 0;
    private paper: Paper;
    private context: SessionContext;
    private state: SearchState = INITIAL_STATE;
    // 図の今の開閉
    private graph: Set<number>;
    // 期待。user は使う人が畳んでいる枝、shutLater は今の一致になったあとに使う人が閉じた枝
    private user = new Set<number>();
    private shutLater = new Set<number>();
    private current: HitKey | null = null;
    private member: number | null = null;
    private visit = 0;
    private text = '';
    private settings: SearchSettings = { details: true, folded: true };
    private isOpen = false;
    private found: Found[] = [];
    private inView = new Set<HitKey>();
    private readonly history: string[] = [];
    readonly seen = { moved: 0, opened: 0, reclosed: 0, lost: 0, carriedOpen: 0, groupInside: 0, shifted: 0, twins: 0, keptShut: 0, forgotShut: 0 };

    constructor(seed: number) {
        this.int = seededInts(seed);
        this.paper = this.newPaper();
        this.context = this.contextFor(this.paper);
        this.graph = this.someBranches();
    }

    private readonly pickOne = <T>(items: readonly T[]): T => items[this.int(items.length)]!;
    private readonly word = (): string => `${this.pickOne(['決済', '決算', '返済', '画面', '設計'])} ${++this.serial}`;
    private readonly someBranches = (): Set<number> => new Set(branchesOf(this.paper).filter(() => this.int(3) === 0));

    private newPaper(): Paper {
        const size = 5 + this.int(36);
        const parents: Array<number | null> = [null];
        // 番号が文書の順 (深さ優先) になるように、親は直前のノードかその祖先から選ぶ
        const line = [1];
        for (let id = 2; id <= size; id++) {
            line.length = 1 + this.int(line.length);
            parents.push(line.at(-1) ?? 1);
            line.push(id);
        }
        return {
            parents,
            names: parents.map(this.word),
            details: parents.map(() => (this.int(4) === 0 ? this.word() : null)),
            groups: ['a', 'b'].map((id) => ({ id, label: this.word(), members: sorted(new Set([1, 2, 3].map(() => 1 + this.int(size)))) })),
        };
    }

    private contextFor(paper: Paper): SessionContext {
        const corpus = corpusFrom(paper.parents.map((parent, index) => ({ parent, name: paper.names[index] ?? '', details: paper.details[index] ?? undefined })), paper.groups);
        return { corpus, shown: () => SEARCHABLE, onScreen: (hit) => this.inView.has(hit.key) };
    }

    // 一部のノード、詳細、枠の名前を替えた文書。木の形は同じ
    private reworded(chance: number): Paper {
        const { parents, names, details, groups } = this.paper;
        const change = (text: string): string => (this.int(chance) === 0 ? this.word() : text);
        return { parents, names: names.map(change), details: details.map((text) => (text === null ? null : change(text))), groups: groups.map((group) => ({ ...group, label: change(group.label) })) };
    }

    private goTo({ key, members }: Found): void {
        this.current = key;
        this.member = members.find((id) => isVisible(this.paper, id, this.user)) ?? members[0]!;
        this.shutLater.clear();
        this.visit++;
        this.seen.moved++;
    }
    private drop(): void {
        this.current = null;
        this.member = null;
        this.shutLater.clear();
    }
    private choose(): void {
        const hit = this.found.find(({ key }) => this.inView.has(key)) ?? this.found[0];
        if (hit === undefined) this.drop();
        else this.goTo(hit);
    }
    private search(): Found | undefined {
        this.found = foundIn(this.paper, this.text, this.settings, this.user);
        return this.found.find(({ key }) => key === this.current);
    }
    // 要件の式: 使う人が畳んでいる枝から、今の一致の祖先 (今の一致になったあとに使う人が閉じた枝を除く) を引く
    private expectedFolds(): Set<number> {
        if (!this.isOpen || this.member === null) return new Set(this.user);
        const opened = above(this.paper, this.member).filter((id) => !this.shutLater.has(id));
        return new Set([...this.user].filter((id) => !opened.includes(id)));
    }

    private type(): string {
        const text = this.pickOne(['決', '決済', '済', '算', '画面', '', ' 決', '決 ', 'なし']);
        this.state = typeText(this.state, this.context, text);
        const isSame = text.trim() === this.text.trim();
        this.text = text;
        if (!isSame && this.search() === undefined) this.choose();
        return `打つ ${JSON.stringify(text)}`;
    }
    private move(by: 1 | -1): string {
        this.state = step(this.state, this.context, by);
        if (this.found.length > 0) {
            const at = this.found.findIndex(({ key }) => key === this.current);
            if (at === -1 && by === 1) this.choose();
            else this.goTo(at === -1 ? this.found.at(-1)! : this.found[(at + by + this.found.length) % this.found.length]!);
        }
        return by === 1 ? '次へ' : '前へ';
    }
    private pickRow(): string {
        const hit = this.found.length === 0 || this.int(10) === 0 ? null : this.pickOne(this.found);
        this.state = pick(this.state, this.context, hit?.key ?? 'n:999');
        if (hit !== null) this.goTo(hit);
        return `行 ${hit?.key ?? 'n:999'}`;
    }
    private toggle(name: keyof SearchSettings): string {
        this.settings = { ...this.settings, [name]: !this.settings[name] };
        this.state = changeSettings(this.state, this.context, this.settings);
        if (this.search() === undefined) this.choose();
        return `切り替え ${name} ${this.settings[name]}`;
    }
    private fold(kind: 'one' | 'set' | 'whole'): string {
        const branches = branchesOf(this.paper);
        const after = kind === 'one' ? new Set(this.graph) : this.int(3) === 0 ? new Set<number>() : this.someBranches();
        if (kind === 'one' && branches.length > 0) {
            // 半分は、今の一致を中に持つ枝を選ぶ
            const around = this.member === null ? [] : above(this.paper, this.member);
            const branch = this.pickOne(around.length > 0 && this.int(2) === 0 ? around : branches);
            if (!after.delete(branch)) after.add(branch);
        }
        if (kind === 'whole') {
            this.user = new Set(after);
            this.shutLater = new Set(after);
        } else {
            for (const id of branches) {
                if (after.has(id) === this.graph.has(id)) continue;
                for (const list of [this.user, this.shutLater]) {
                    if (after.has(id)) list.add(id);
                    else list.delete(id);
                }
            }
        }
        this.state = takeFolds(this.state, this.context, after, kind === 'whole');
        const had = this.current !== null;
        if (this.search() === undefined) this.drop();
        // 今の一致が残っていれば、使う人が見ている図の開閉を直す必要がない
        if (!had || this.current !== null) this.same('使う人の開け閉めのあとの図', sorted(shownFolds(this.state, this.context.corpus)), sorted(after));
        else this.seen.lost++;
        return `枝 ${kind} ${sorted(after)}`;
    }
    private finish(): string {
        const before = sorted(shownFolds(this.state, this.context.corpus));
        this.state = closeSearch(this.state, this.context.corpus);
        this.same('閉じる前とあとの見える開閉', sorted(shownFolds(this.state, this.context.corpus)), before);
        this.user = new Set(this.graph);
        this.shutLater.clear();
        this.isOpen = false;
        return '閉じる';
    }
    private start(): string {
        this.state = openSearch(this.state, this.context, this.graph);
        this.isOpen = true;
        this.user = new Set(this.graph);
        this.shutLater.clear();
        const kept = this.search();
        if (kept !== undefined && this.inView.has(kept.key)) this.goTo(kept);
        else this.choose();
        return '開く';
    }
    // 外からの差し替え。開閉が引き継がれるか、文書の初めに戻る。初めに戻るときは、番号がずれるだけのことも、別の文書になることもある
    private replace(): string {
        const before = this.context.corpus;
        const old = this.paper;
        const kind = this.pickOne(['引き継ぐ', '引き継ぐ', '言い換え', 'ずれる', 'ずれる', '別の文書'] as const);
        if (kind === 'ずれる') this.paper = this.shifted().paper;
        else this.paper = kind === '別の文書' ? this.newPaper() : this.reworded(3);
        this.context = this.contextFor(this.paper);
        const isKept = kind === '引き継ぐ';
        const folded = isKept ? this.graph : this.someBranches();
        this.state = takeDocument(this.state, this.context, isKept ? { kind: 'kept' } : { kind: 'reset', before, folded });
        if (!this.isOpen) {
            this.drop();
            this.graph = folded;
            return `閉じている間の差し替え ${kind}`;
        }
        const inside = this.member === null ? [] : above(old, this.member);
        const shutBefore = new Set([...this.shutLater].filter((id) => inside.includes(id)));
        const others = this.shutLater.size > shutBefore.size;
        if (!isKept) {
            this.user = new Set(folded);
            this.shutLater.clear();
            const stayed = this.member === null ? null : sameNode(old, this.paper, this.member);
            if (this.member !== null && stayed === null && this.paper.names.includes(old.names[this.member - 1] ?? '')) this.seen.twins++;
            if (stayed !== null && stayed !== this.member) this.seen.shifted++;
            this.member = stayed;
            if (this.current?.startsWith('n:')) this.current = stayed === null ? null : `n:${stayed}`;
        }
        this.settle(this.search());
        if (!isKept) this.keepShut(old, shutBefore, folded);
        if (!isKept && (others || this.shutLater.size < shutBefore.size)) this.seen.forgotShut++;
        return `差し替え ${kind} ${isKept ? '' : sorted(folded)}`;
    }
    // 開閉が文書の初めに戻っても、検索が開いた枝 (今の一致の移る先を中に持つ枝) を使う人が閉じていて、差し替えのあとも
    // 中に今の一致があれば、閉じたまま。ほかは初めに戻る
    private keepShut(old: Paper, shutBefore: ReadonlySet<number>, folded: ReadonlySet<number>): void {
        const around = this.member === null ? [] : above(this.paper, this.member);
        this.shutLater = new Set([...shutBefore].map((id) => sameNode(old, this.paper, id)).filter((id) => id !== null && around.includes(id)) as number[]);
        if (this.shutLater.size === 0) return;
        this.seen.keptShut++;
        this.user = new Set([...folded, ...this.shutLater]);
        if (this.search() !== undefined) return;
        // 閉じたままの枝のせいで対象から外れたら、中に今の一致を持つ枝がなくなる
        this.drop();
        this.user = new Set(folded);
        this.search();
    }
    // 残った今の一致の、移る先のノードがメンバーでなくなっていれば選び直す
    private settle(kept: Found | undefined): void {
        if (kept === undefined) this.drop();
        else if (this.member === null || !kept.members.includes(this.member)) this.member = kept.members.find((id) => isVisible(this.paper, id, this.user)) ?? kept.members[0]!;
    }
    // ノードを 1 つ足すか、配下ごと消した文書。残ったノードの番号がずれる。足すノードは、ほかのノードと同じ名前のこともある
    private shifted(): { paper: Paper; carry: Carry; what: string } {
        const { parents, names, details, groups } = this.paper;
        const size = parents.length;
        const move = (carry: Carry, paper: Paper): Paper => ({ ...paper, parents: paper.parents.map((parent) => (parent === null ? null : (carry([parent])[0] ?? null))), groups: groups.map((group) => ({ ...group, members: carry(group.members) })) });
        if (size === 1 || this.int(2) === 0) {
            const at = 1 + this.int(size);
            const twin = this.int(4) === 0 ? names[(this.member ?? 1 + this.int(size)) - 1] : undefined;
            const carry: Carry = (ids) => [...ids].map((id) => (id > at ? id + 1 : id));
            const moved = move(carry, this.paper);
            const added = <T>(items: readonly T[], item: T): T[] => [...items.slice(0, at), item, ...items.slice(at)];
            return { paper: { ...moved, parents: added(moved.parents, at), names: added(names, twin ?? this.word()), details: added(details, null) }, carry, what: `${at} の下に足す` };
        }
        const at = 2 + this.int(size - 1);
        const gone = new Set(parents.flatMap((_, index) => (index + 1 === at || above(this.paper, index + 1).includes(at) ? [index + 1] : [])));
        const carry: Carry = (ids) => [...ids].flatMap((id) => (gone.has(id) ? [] : [id > at ? id - gone.size : id]));
        const rest = <T>(items: readonly T[]): T[] => items.filter((_, index) => !gone.has(index + 1));
        return { paper: move(carry, { parents: rest(parents), names: rest(names), details: rest(details), groups }), carry, what: `${at} を消す` };
    }
    // GUI 編集の書き換え: 名前を変える、ノードを足す、ノードを配下ごと消す
    private rewrite(): string {
        const before = this.context.corpus;
        const shown = this.expectedFolds();
        let carry: Carry = (ids) => [...ids];
        let what: string;
        if (this.int(3) === 0) {
            // 半分は今の一致のノードの名前を変える
            const target = this.member !== null && this.int(2) === 0 ? this.member : 1 + this.int(this.paper.names.length);
            this.paper = { ...this.paper, names: this.paper.names.map((name, index) => (index + 1 === target ? this.word() : name)) };
            what = `${target} の名前`;
        } else {
            ({ paper: this.paper, carry, what } = this.shifted());
        }
        this.context = this.contextFor(this.paper);
        this.state = takeDocument(this.state, this.context, { kind: 'carried', before, carry });

        const withChildren = (ids: Iterable<number>): Set<number> => new Set(carry(ids).filter((id) => this.paper.parents.includes(id)));
        const had = this.current !== null;
        this.user = withChildren(this.user);
        this.shutLater = withChildren(this.shutLater);
        this.member = this.member === null ? null : (carry([this.member])[0] ?? null);
        if (this.current?.startsWith('n:')) this.current = this.member === null ? null : `n:${this.member}`;
        const kept = this.search();
        this.settle(kept);
        if (had && kept === undefined) {
            // 検索が開いていた枝は、使う人が開いたものとして残る
            const left = withChildren(shown);
            if (left.size < this.user.size) this.seen.carriedOpen++;
            this.user = left;
            this.search();
        }
        return `書き換え ${what}`;
    }
    // 閉じている間に来た操作は、同じ値を返す
    private stray(): string {
        const { state, context } = this;
        for (const move of [type('決'), next, previous, row('n:1'), settings({ folded: !state.settings.folded }), setFolded(1), wholeFolds(), close]) {
            if (move(state, context) !== state) this.same('閉じている間の操作', '別の値', '同じ値');
        }
        // 使う人は、検索と関係なく枝を開け閉めする
        this.graph = this.someBranches();
        return `閉じている間に枝 ${sorted(this.graph)}`;
    }

    private same(what: string, actual: unknown, expected: unknown): void {
        if (JSON.stringify(actual) === JSON.stringify(expected)) return;
        expect(actual, `${what}\n${this.history.join('\n')}\n親 ${JSON.stringify(this.paper.parents)}`).toEqual(expected);
    }

    step(): void {
        // 画面に見えている一致。閉じた枝の中のものは見えない
        this.inView = new Set();
        this.paper.names.forEach((_, index) => {
            if (this.int(4) === 0 && isVisible(this.paper, index + 1, this.graph)) this.inView.add(`n:${index + 1}`);
        });
        for (const { id, members } of this.paper.groups) if (this.int(4) === 0 && members.some((member) => isVisible(this.paper, member, this.graph))) this.inView.add(`g:${id}`);

        const previousState = this.state;
        const written = snapshot(previousState);
        const visits = this.visit;
        const action = this.isOpen
            ? this.pickOne([() => this.type(), () => this.type(), () => this.move(1), () => this.move(1), () => this.move(1), () => this.move(-1), () => this.move(-1), () => this.pickRow(), () => this.pickRow(), () => this.toggle('details'), () => this.toggle('folded'), () => this.fold('one'), () => this.fold('one'), () => this.fold('one'), () => this.fold('set'), () => this.fold('whole'), () => this.finish(), () => this.replace(), () => this.replace(), () => this.rewrite(), () => this.rewrite()])
            : this.pickOne([() => this.start(), () => this.start(), () => this.start(), () => this.stray(), () => this.replace()]);
        this.history.push(`${this.history.length + 1}. (次の結果) `);
        const what = action();
        this.history[this.history.length - 1] = `${this.history.length}. ${what} → ${this.state.current ?? 'なし'} / 閉 ${sorted(shownFolds(this.state, this.context.corpus))}`;
        this.same('渡した状態は変わらない', snapshot(previousState), written);
        this.check(visits);
    }

    private check(visits: number): void {
        const { state, context } = this;
        this.same('開いているか、文字、移った回数', [state.open, state.text, state.visit], [this.isOpen, this.text, this.visit]);
        this.same('今の一致と移る先', [state.current, state.member], [this.current, this.member]);
        if (!this.isOpen) return;
        const folds = this.expectedFolds();
        this.same('対象の一致', state.hits.map((hit) => hit.key), this.found.map(({ key }) => key));
        this.same('使う人の開閉', sorted(state.closed), sorted(this.user));
        this.same('見える開閉', sorted(shownFolds(state, context.corpus)), sorted(folds));
        const at = this.found.findIndex(({ key }) => key === this.current);
        this.same('件数の表示', position(state), { at: at === -1 ? null : at + 1, count: this.found.length });
        this.same('今の一致の中身', currentHit(state)?.key ?? null, at === -1 ? null : this.found[at]?.key);
        if (this.current !== null && at === -1) this.same('今の一致は一致の並びの中', this.current, '並びの中の鍵');
        if (this.visit > visits && this.member !== null) this.same('移った直後は、移る先が見えている', isVisible(this.paper, this.member, shownFolds(state, context.corpus)), true);

        if (folds.size < this.user.size) this.seen.opened++;
        if (this.member !== null && !isVisible(this.paper, this.member, folds)) this.seen.reclosed++;
        if (this.current?.startsWith('g:') && folds.size < this.user.size) this.seen.groupInside++;
        this.graph = folds;
    }
}

const snapshot = (state: SearchState): string => JSON.stringify([state.open, state.text, state.query, state.settings, sorted(state.closed), sorted(state.reclosed), state.hits.map((hit) => hit.key), state.current, state.member, state.visit]);

describe('でたらめな操作の列 (種を固定した乱数)', () => {
    it('1,200 本 × 30 手で、見える開閉、使う人の開閉、対象の一致、今の一致、件数が、要件の文から数えたものと毎回一致する', () => {
        const total = { moved: 0, opened: 0, reclosed: 0, lost: 0, carriedOpen: 0, groupInside: 0, shifted: 0, twins: 0, keptShut: 0, forgotShut: 0 };
        for (let seed = 1; seed <= 1200; seed++) {
            const walk = new Walk(seed);
            for (let count = 0; count < 30; count++) walk.step();
            for (const name of Object.keys(total) as Array<keyof typeof total>) total[name] += walk.seen[name];
        }
        // 見たい場面が十分に起きていること: 移る、検索が枝を開いている、使う人が今の一致の枝を閉じている、
        // 枝を閉じて今の一致をなくす、書き換えで開いた枝が残る、グループのために枝を開く、
        // 差し替えで今の一致の番号がずれる、同じ名前のノードが 2 つあって今の一致を決められない、
        // 開閉が初めに戻る差し替えで、使う人が閉じた枝が閉じたまま残る、残らずに初めへ戻る
        expect(total.moved).toBeGreaterThan(5000);
        expect(total.opened).toBeGreaterThan(1000);
        expect(total.reclosed).toBeGreaterThan(300);
        expect(total.lost).toBeGreaterThan(30);
        expect(total.carriedOpen).toBeGreaterThan(30);
        expect(total.groupInside).toBeGreaterThan(100);
        expect(total.shifted).toBeGreaterThan(50);
        expect(total.twins).toBeGreaterThan(5);
        expect(total.keptShut).toBeGreaterThan(30);
        expect(total.forgotShut).toBeGreaterThan(50);
    }, 30_000);
});
