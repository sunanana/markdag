// 検索の状態と、操作ごとの状態の移り変わり (DOM を使わない)。状態は変えない値で、どの関数も前の状態から次の状態を作って返す。
// 状態が持つのは、使う人の開閉 (closed)、今の一致になったあとに使う人が閉じた枝 (reclosed)、今の一致と移る先のノード (member)。
// 図に見せる開閉は持たずに毎回計算する: 使う人の開閉から、今の一致の祖先のうち使う人が閉じ直していないものを除く。
// 検索が一時的に開いた枝は、今の一致が替われば式の上で閉じるので、覚えておいて閉じ直す必要がない。
// 差し替えで開閉が文書の初めに戻っても、今の一致を中に持つ枝のうち使う人が閉じ直したものだけは、同じ枝を見つけて閉じたままにする。
// 閉じたときに残った開閉をアプリへ知らせるかは、アプリが最後に知った使う人の開閉 (told) と比べて決める。
// 図を動かすのは移ったとき (visit が増えたとき) だけで、打ち足し、開け閉め、文書の変化で今の一致が残っても増やさない。
import { ancestorsOf, findHits, isFolded, memberOf, type Corpus, type Hit, type HitKey, type ShownPlaces } from './find';
import { foldQuery } from './text';

export interface SearchSettings {
    // 詳細も探す
    details: boolean;
    // 畳まれているノードも探す
    folded: boolean;
}

export interface SearchState {
    readonly open: boolean;
    // 入力欄の文字そのまま
    readonly text: string;
    // 畳んだ文字。'' なら文字なし
    readonly query: string;
    readonly settings: SearchSettings;
    // 使う人が畳んでいる枝。検索が一時的に開いた枝も入ったまま
    readonly closed: ReadonlySet<number>;
    // 今の一致になったあとに使う人が閉じた枝。今の一致の祖先でなくても入れる (書き換えで、あとから祖先になることがある)
    readonly reclosed: ReadonlySet<number>;
    // アプリが使う人の開閉として知っている開閉。開いたときの開閉と、検索以外の開け閉めのたびに知らせた開閉
    // (検索が一時的に開いた枝も、開いたまま入っている)
    readonly told: ReadonlySet<number>;
    // 対象の一致 (切り替えを当てたあと)
    readonly hits: readonly Hit[];
    readonly current: HitKey | null;
    // 今の一致の、移る先のノード。移ったときに決めて固定する (グループで毎回選び直すと、使う人が閉じた枝の代わりに別の枝が開く)
    readonly member: number | null;
    // 移った回数。増えたときだけ図を動かす
    readonly visit: number;
}

// 図と文書について、状態の関数が聞くこと
export interface SessionContext {
    corpus: Corpus;
    shown(id: number): ShownPlaces;
    // 動き終えた位置で、画面に全体が見えているか。閉じた枝の中のノードは false
    onScreen(hit: Hit): boolean;
}

// 文書の変わり方。before は変わる前の文書のもの
export type DocumentChange =
    // 木の形も開閉も引き継がれた。文書は同じで、見せ方だけが変わったときは before がない
    | { kind: 'kept'; before?: Corpus }
    // 開閉が文書の初めに戻った
    | { kind: 'reset'; before: Corpus; folded: Iterable<number> }
    // GUI 編集の書き換え。carry は変わる前の id を、変わったあとの同じノードの id に写す (なくなったノードは除く)
    | { kind: 'carried'; before: Corpus; carry: (ids: Iterable<number>) => number[] };

const NONE: ReadonlySet<number> = new Set();

export const INITIAL_STATE: SearchState = {
    open: false,
    text: '',
    query: '',
    settings: { details: true, folded: true },
    closed: NONE,
    reclosed: NONE,
    told: NONE,
    hits: [],
    current: null,
    member: null,
    visit: 0,
};

// 図に見せる開閉。閉じていれば使う人の開閉そのもの
export function shownFolds(state: SearchState, corpus: Corpus): Set<number> {
    const folds = new Set(state.closed);
    if (!state.open || state.member === null) return folds;
    for (const id of ancestorsOf(corpus, state.member)) if (!state.reclosed.has(id)) folds.delete(id);
    return folds;
}

export function currentHit(state: SearchState): Hit | null {
    return hitOf(state, state.current) ?? null;
}

// at は 1 から
export function position(state: SearchState): { at: number | null; count: number } {
    const index = state.hits.findIndex((hit) => hit.key === state.current);
    return { at: index === -1 ? null : index + 1, count: state.hits.length };
}

export function openSearch(state: SearchState, context: SessionContext, folded: Iterable<number>): SearchState {
    if (state.open) return state;
    const closed = branchesIn(context.corpus, folded);
    const next = searched({ ...state, open: true, closed, reclosed: NONE, told: closed }, context);
    const last = currentHit(next);
    return last !== null && context.onScreen(last) ? movedTo(next, context, last) : chosen(next, context);
}

// 閉じても図の開閉が変わらないように、見えている開閉を使う人の開閉にする
export function closeSearch(state: SearchState, corpus: Corpus): SearchState {
    return state.open ? { ...state, open: false, closed: shownFolds(state, corpus), reclosed: NONE } : state;
}

export function typeText(state: SearchState, context: SessionContext, text: string): SearchState {
    if (!state.open || text === state.text) return state;
    const query = foldQuery(text);
    return query === state.query ? { ...state, text } : keptOrChosen({ ...state, text, query }, context);
}

export function changeSettings(state: SearchState, context: SessionContext, settings: SearchSettings): SearchState {
    return state.open ? keptOrChosen({ ...state, settings }, context) : state;
}

export function step(state: SearchState, context: SessionContext, by: 1 | -1): SearchState {
    if (!state.open || state.hits.length === 0) return state;
    const index = state.hits.findIndex((hit) => hit.key === state.current);
    if (index === -1 && by === 1) return chosen(state, context);
    // 今の一致がないときの前へは、最後の一致
    const next = state.hits.at(index === -1 ? -1 : (index + by) % state.hits.length);
    return next === undefined ? state : movedTo(state, context, next);
}

export function pick(state: SearchState, context: SessionContext, key: HitKey): SearchState {
    const hit = hitOf(state, key);
    return state.open && hit !== undefined ? movedTo(state, context, hit) : state;
}

// 検索以外の開け閉めのあと。folded は図の今の開閉。whole は全体の指定で、検索が一時的に開いた枝も使う人が開けたものとして取り込む
export function takeFolds(state: SearchState, context: SessionContext, folded: Iterable<number>, whole: boolean): SearchState {
    if (!state.open) return state;
    const figure = branchesIn(context.corpus, folded);
    // アプリへの知らせは、この結果を図に当てたあとに出る
    const taken = (next: SearchState): SearchState => ({ ...next, told: shownFolds(next, context.corpus) });
    if (whole) return taken(keptOrNone({ ...state, closed: figure, reclosed: figure }, context, state.member));
    const shown = shownFolds(state, context.corpus);
    const take = (ids: ReadonlySet<number>): Set<number> => {
        const next = new Set(ids);
        for (const id of figure) if (!shown.has(id)) next.add(id);
        for (const id of shown) if (!figure.has(id)) next.delete(id);
        return next;
    };
    return taken(keptOrNone({ ...state, closed: take(state.closed), reclosed: take(state.reclosed) }, context, state.member));
}

// 文書が変わったあと。context の corpus は新しい文書のもの。どの変わり方でも図は動かさない
export function takeDocument(state: SearchState, context: SessionContext, change: DocumentChange): SearchState {
    // 閉じている間は木を追わないので、覚えていた今の一致は別のノードを指すかもしれない
    if (!state.open) return withoutCurrent(state);
    const { corpus } = context;
    const member = state.member === null ? null : followed(corpus, change, state.member);
    if (change.kind === 'kept') {
        // 木の形は同じなので、見分けられなくても、なくさずに同じ番号のままにする
        const stays = member ?? state.member;
        return keptOrNone(rekeyed(state, stays), context, stays);
    }
    if (change.kind === 'reset') {
        const closed = branchesIn(corpus, change.folded);
        const next = keptOrNone(rekeyed({ ...state, closed, reclosed: NONE, told: closed }, member), context, member);
        const reclosed = reclosedIn(next, corpus, state, change.before);
        return reclosed.size === 0 ? next : keptOrNone({ ...next, closed: new Set([...next.closed, ...reclosed]), reclosed }, context, next.member);
    }
    const carried = (ids: Iterable<number>): Set<number> => branchesIn(corpus, change.carry(ids));
    const next = keptOrNone(rekeyed({ ...state, closed: carried(state.closed), reclosed: carried(state.reclosed), told: carried(state.told) }, member), context, member);
    if (state.current === null || next.current !== null) return next;
    // 直したばかりのノードが閉じ直した枝に隠れないように、検索が開いていた枝を使う人が開けたものとして残す
    return searched({ ...next, closed: carried(shownFolds(state, change.before)) }, context);
}

// 変わる前の文書の一致の鍵を、変わったあとの文書での同じ一致の鍵にする。決められなければ null。グループの鍵は番号によらない
export function followedKey(corpus: Corpus, change: DocumentChange, key: HitKey): HitKey | null {
    if (!key.startsWith('n:')) return key;
    const id = followed(corpus, change, Number(key.slice(2)));
    return id === null ? null : `n:${id}`;
}

// 変わる前の文書の id のノードの、変わったあとの文書での id。決められなければ null。
// 編集の層の写し方は、ほかの親へ付け替えたノードを、消えて足されたものとみなすので、名前でも探す
function followed(corpus: Corpus, change: DocumentChange, id: number): number | null {
    if (change.kind === 'carried') return change.carry([id])[0] ?? namesakeIn(corpus, change.before, id);
    const { before } = change;
    if (before === undefined) return id;
    const same = sameNodeIn(corpus, before, id);
    if (same !== null || change.kind !== 'kept') return same;
    // 木の形が同じで、この番号に来た名前が前の文書になければ、名前を書き換えただけ
    const name = corpus.nodes[id - 1]?.refText;
    return before.nodes.some((node) => node.refText === name) ? null : id;
}

const hitOf = (state: SearchState, key: HitKey | null): Hit | undefined => state.hits.find((hit) => hit.key === key);

const withoutCurrent = (state: SearchState): SearchState => ({ ...state, reclosed: NONE, current: null, member: null });

// 子のあるノードだけを残す。子のない id が残ると、あとで子が足されたときに勝手に閉じる
function branchesIn(corpus: Corpus, ids: Iterable<number>): Set<number> {
    const parents = new Set(corpus.nodes.map((node) => node.parent));
    return new Set([...ids].filter((id) => parents.has(id)));
}

// 対象の一致を探し直す。畳まれているかは使う人の開閉で見るので、検索が一時的に開いた枝の中も畳まれているとみなす
function searched(state: SearchState, { corpus, shown }: SessionContext): SearchState {
    const hits = findHits(corpus, state.query, state.settings.details, shown);
    return { ...state, hits: state.settings.folded ? hits : hits.filter((hit) => !isFolded(corpus, hit, state.closed)) };
}

// 一致へ移る。同じ一致へもう一度移っても、使う人が閉じ直した枝はまた開く
function movedTo(state: SearchState, { corpus }: SessionContext, hit: Hit): SearchState {
    return { ...state, current: hit.key, member: memberOf(corpus, hit, state.closed), reclosed: NONE, visit: state.visit + 1 };
}

// 画面に全体が見えている最初の一致、なければ最初の一致へ移る。一致がなければ今の一致なし
function chosen(state: SearchState, context: SessionContext): SearchState {
    const hit = state.hits.find((candidate) => context.onScreen(candidate)) ?? state.hits[0];
    return hit === undefined ? withoutCurrent(state) : movedTo(state, context, hit);
}

// 探し方が変わったとき。今の一致が残れば動かさず、残らなければ選び直して移る
function keptOrChosen(state: SearchState, context: SessionContext): SearchState {
    const next = searched(state, context);
    return currentHit(next) === null ? chosen(next, context) : next;
}

// 開閉か文書が変わったとき。今の一致が残らなければ、選び直さずに今の一致なしにする。
// グループの移る先は、メンバーから外れたか、文書から消えたときだけ選び直す
function keptOrNone(state: SearchState, context: SessionContext, member: number | null): SearchState {
    const next = searched(state, context);
    const hit = currentHit(next);
    if (hit === null) return withoutCurrent(next);
    const stays = member !== null && (hit.kind === 'node' || hit.members.includes(member));
    return { ...next, member: stays ? member : memberOf(context.corpus, hit, next.closed) };
}

// 今の一致がノードなら、変わったあとの文書での同じノードを指し直す。グループの鍵は番号によらないので変えない
function rekeyed(state: SearchState, member: number | null): SearchState {
    if (currentHit(state)?.kind !== 'node') return state;
    return { ...state, current: member === null ? null : `n:${member}` };
}

// 差し替えの前 (state) に今の一致を中に持っていて使う人が閉じ直した枝のうち、差し替えのあと (next) も今の一致を中に持つもの
function reclosedIn(next: SearchState, corpus: Corpus, state: SearchState, before: Corpus): Set<number> {
    if (state.member === null || next.member === null) return new Set();
    const around = new Set(ancestorsOf(corpus, next.member));
    const shut = ancestorsOf(before, state.member).filter((id) => state.reclosed.has(id));
    return new Set(shut.flatMap((id) => sameNodeIn(corpus, before, id) ?? []).filter((id) => around.has(id)));
}

// 変わる前の文書の id のノードを、変わったあとの文書で見つける。番号も名前も同じならそれ、番号がずれていれば名前で探す
function sameNodeIn(corpus: Corpus, before: Corpus, id: number): number | null {
    const name = before.nodes[id - 1]?.refText;
    return name !== undefined && corpus.nodes[id - 1]?.refText === name ? id : namesakeIn(corpus, before, id);
}

// 同じ名前のノードが、変わる前とあとのどちらの文書にも 1 つだけのときにそれ。決められなければ null
function namesakeIn(corpus: Corpus, before: Corpus, id: number): number | null {
    const name = before.nodes[id - 1]?.refText;
    if (name === undefined) return null;
    const [found, ...others] = corpus.nodes.filter((node) => node.refText === name);
    const alone = others.length === 0 && before.nodes.filter((node) => node.refText === name).length === 1;
    return alone && found !== undefined ? found.id : null;
}
