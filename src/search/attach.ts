// 図の中の検索を図に付ける。検索バー、キー、図からの知らせを状態の遷移につなぎ、替わった状態を図に当てる。
// 図に当てるのは、一致から決めた印と薄さ、色を付ける文字の要素、閉じた枝に出す「中に N 件」の札、枝の開閉と吹き出し、一致へ移る動き。
// 何を見せるかは状態と図の今の形だけから毎回決めるので、描き直しのあとも同じ関数で付け直せる。
// 図を変える呼び出しはアプリと文書のフックを同期で呼び、その中で文書か開閉が変わることがある。そのときは状態だけを替え、
// 当て終えたところで初めから当て直す。
// 編集の層が文書を書き換えている間は、図からの知らせを覚えるだけにして、描き直しが済んでから 1 回で当てる。
import { boundsOf, type Rect } from '../layout/layout';
import { spaceFrom, type ClientSpace } from '../view/client-space';
import { focusedIn, isFocusNowhere, keyTargetIn, targetIn } from '../view/focus';
import { searchPortOf, type SearchMarks, type SearchPort } from '../view/search-port';
import { contentParts, wholeContentOf, type Measurable } from '../view/tag-line';
import type { MarkdagView, ViewTransform } from '../view/view';
import { SearchBar } from './bar';
import { ancestorsOf, corpusOf, insideCounts, memberOf, type Corpus, type GroupHit, type Hit, type HitKey, type NodeHit } from './find';
import { searchHostOf, setSearchLink, type ClosedMatch, type SearchHost, type SearchKeep } from './host';
import { isApplePlatform, pageKey, type SearchKey } from './keys';
import { fontSizeOf, InsideLabels } from './labels';
import { HighlightPaint, rangesIn, type PaintTarget } from './paint';
import { isClear, moveInto, popoverRoom, readableScale, type Area, type Offset } from './place';
import { rowsOf, type ResultRow } from './rows';
import {
    changeSettings,
    closeSearch,
    currentHit,
    followedKey,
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
    type SearchState,
    type SessionContext,
} from './session';

// 吹き出しに出る詳細かタグに一致があるか (移ると吹き出しを開くノード)
export function isInPopover(port: SearchPort, hit: Hit): boolean {
    if (hit.kind === 'group') return false;
    const places = port.places(hit.id);
    return (hit.details.length > 0 && places.details === 'popover') || (hit.tags.length > 0 && places.tags === 'popover');
}

// 図に渡す印と薄さ。検索が閉じていれば null
export function marksOf(state: SearchState, corpus: Corpus, port: SearchPort): SearchMarks | null {
    if (!state.open) return null;
    const current = currentHit(state);
    const labels = new Map(corpus.groups.map(({ id, label }) => [id, label.text]));
    return {
        dim: state.hits.length > 0,
        nodes: new Set(state.hits.flatMap((hit) => (hit.kind === 'node' ? [hit.id] : []))),
        details: new Set(state.hits.flatMap((hit) => (hit.kind === 'node' && isInPopover(port, hit) ? [hit.id] : []))),
        current: current?.kind === 'node' ? current.id : null,
        groups: new Map(state.hits.flatMap((hit) => (hit.kind === 'group' ? [[hit.group, { text: labels.get(hit.group) ?? '', ranges: hit.ranges }] as const] : []))),
        currentGroup: current?.kind === 'group' && state.member !== null ? { group: current.group, member: state.member } : null,
    };
}

// 色を付ける文字の要素。見えているノードの名前、右に出ているグループの名前、中に出ている詳細とタグ、開いている吹き出しの中。
// 文字を代わりの絵に替えている間は、ノードの中を入れない (Safari が、隠れた文字の色を関係のない文字に付け、戻しても消えたままにするため)
export function paintTargetsOf(state: SearchState, port: SearchPort): PaintTarget[] {
    if (!state.open) return [];
    const popover = port.popover();
    const hidden = port.root.hasAttribute('data-lod');
    return state.hits.flatMap((hit): PaintTarget[] => {
        if (hit.kind === 'group') return [];
        const roots = [...(hidden ? [] : nodeRoots(state, port, hit)), ...(popover?.id === hit.id ? popoverRoots(state, port, hit, popover.element) : [])];
        return roots.map(({ root, scope }) => ({ root, scope, query: state.query, current: hit.key === state.current }));
    });
}

type PaintRoot = Pick<PaintTarget, 'root' | 'scope'>;

const contentOf = (port: SearchPort, id: number): Element | null => port.elementOf(id)?.querySelector('.mdag-content') ?? null;
// 図の側が吹き出しを置くときに測るものと同じ
const wholeOf = (port: SearchPort, id: number): Measurable | null => wholeContentOf(contentOf(port, id)?.parentElement ?? undefined);

const rootsIn = (parent: Element, selector: string): PaintRoot[] => [...parent.querySelectorAll(selector)].map((root) => ({ root, scope: 'all' }));

function nodeRoots({ settings }: SearchState, port: SearchPort, { id }: NodeHit): PaintRoot[] {
    const content = contentOf(port, id);
    const box = content?.parentElement;
    if (!content || !box) return [];
    const places = port.places(id);
    return [
        ...contentParts(box).map((root): PaintRoot => ({ root, scope: 'name' })),
        ...(settings.details && places.details === 'node' ? contentParts(box).flatMap((part) => rootsIn(part, '.mdag-details')) : []),
        ...rootsIn(box, ':scope > .mdag-labels'),
        ...(places.tags === 'node' ? rootsIn(box, ':scope > .mdag-tags') : []),
    ];
}

// 吹き出しのタグの行は詳細と同じ入れ物の中にある。詳細を探していないときは、タグの行だけに付ける
function popoverRoots({ settings }: SearchState, port: SearchPort, { id }: NodeHit, popover: HTMLElement): PaintRoot[] {
    return rootsIn(popover, settings.details && port.places(id).details === 'popover' ? ':scope > .mdag-details' : '.mdag-popover-tags');
}

export interface DiagramSearch {
    readonly isOpen: boolean;
    // ⌘F と同じ。もう開いていれば、入力欄にフォーカスを戻して文字を全部選ぶ
    open(): void;
    // Esc と同じ。フォーカスは、検索バーの中か、どこにもないときだけ図へ移す
    close(): void;
    // 開いていれば閉じ、図から外す。何度呼んでもよい
    destroy(): void;
}

// 押している一覧の行か札の一致。離すまでの間に文書が変わったら、変わったあとの同じ一致の鍵にする (決められなければ null)
interface Press {
    key: HitKey | null;
    x: number;
    y: number;
}

// 編集の層が文書を書き換えている間に、図から届いたこと
interface Keeping {
    // 描き直しの知らせ。2 回以上届いたら 1 つにまとめる
    redrawn: { kept: boolean; popover: number | null } | null;
    // 検索以外の開け閉め。全体の指定が混じっていれば true
    refolded: boolean | null;
}

const EMPTY_CORPUS: Corpus = { nodes: [], groups: [] };
// フックが毎回図を変えるときに、当て直しをやめる回数
const MAX_ROUNDS = 10;
// 図の側が、吹き出しを図の辺から離す幅
const POPOVER_EDGE = 4;
// 押した所からこれより離れて離したら、押すのをやめたとみなす (画面の px)
const PRESS_SLOP = 4;
const TEXT_ENTRY = 'textarea, select, input:not([type="button"], [type="checkbox"], [type="radio"], [type="reset"], [type="submit"], [type="image"], [type="range"], [type="color"], [type="file"])';

const searches = new WeakMap<MarkdagView, DiagramSearch>();

// 図に検索を付ける。もう付いていれば同じものを返し、片付けた図には何もしない検索を返す
export function attachSearch(view: MarkdagView): DiagramSearch {
    const attached = searches.get(view);
    if (attached) return attached;
    const port = searchPortOf(view);
    if (!port) return { isOpen: false, open: () => undefined, close: () => undefined, destroy: () => undefined };
    const search = new FigureSearch(view, port);
    searches.set(view, search);
    return search;
}

// 画像を読みに行かないよう、頁につながない文書で開く
function readHtml(html: string): DocumentFragment {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
}

const isTextEntry = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || target.matches(TEXT_ENTRY));

const isSame = (a: ReadonlySet<number>, b: readonly number[]): boolean => a.size === b.length && b.every((id) => a.has(id));

const shifted = (rect: Rect, { x, y }: Offset): Rect => ({ ...rect, x: rect.x + x, y: rect.y + y });

class FigureSearch implements DiagramSearch {
    private state = INITIAL_STATE;
    // 今の文書の文字。開いている間だけ持つ
    private corpus: Corpus | null = null;
    // 開いている間だけある
    private bar: SearchBar | null = null;
    private listed: { corpus: Corpus; hits: SearchState['hits']; folded: ReadonlySet<number>; rows: ResultRow[] } | null = null;
    private readonly paint = new HighlightPaint();
    private readonly labels: InsideLabels;

    // 図に当て終えた値。移った回数、今の一致の移る先、吹き出しを見せたかったノード、探した文字と切り替え
    private visited = 0;
    private member: number | null = null;
    private wanted: number | null = null;
    private shownQuery = '';
    private shownSettings = INITIAL_STATE.settings;
    // 検索が開いた吹き出しのノード。使う人が閉じるか替えたら null。検索を閉じるときは、これだけを閉じる
    private opened: number | null = null;

    private applying = false;
    private stale = false;
    // 文書が替わったあとの、初めて当てる回か。outside は外からの差し替え、edited は編集の層の書き換え
    private replaced: 'outside' | 'edited' | null = null;
    // 編集の層が文書を書き換えている間だけある。その間は状態だけを替え、図に当てない
    private keeping: Keeping | null = null;
    private pressed: Press | null = null;
    // 閉じるときに、開閉が変わったと知らせるか
    private foldsTaken = false;

    private readonly apple = isApplePlatform(navigator.platform);
    // 図から外すまで付けておく受け口と、開いている間だけの受け口、図の要素に一時の tabindex を付けている間の受け口
    private readonly attached = new AbortController();
    private whileOpen = new AbortController();
    private focusLoan: AbortController | null = null;

    private readonly context: SessionContext;

    constructor(
        private readonly view: MarkdagView,
        private readonly port: SearchPort,
    ) {
        const search = this;
        this.context = {
            get corpus() {
                return search.corpusNow();
            },
            shown: (id) => port.places(id),
            onScreen: (hit) => search.isOnScreen(hit),
        };
        this.labels = new InsideLabels(
            view,
            port,
            (key) => this.press(() => this.pick(key)),
            (id) => this.host?.handleReach(id) ?? 0,
        );
        port.listen({
            get isOpen() {
                return search.isOpen;
            },
            get member() {
                return search.isOpen && !search.keeping ? search.state.member : null;
            },
            repaint: () => {
                // 使う人が、検索の開いた吹き出しを閉じて、同じノードで開き直した
                if (port.popover()?.byUser) this.opened = null;
                if (this.isOpen && !this.applying && !this.keeping) this.repaint();
            },
            rescaled: () => this.labels.rescale(),
            restyled: () => {
                if (this.isOpen && !this.keeping) this.change(takeDocument(this.state, this.context, { kind: 'kept' }));
            },
            folded: (whole) => {
                if (this.keeping) this.keeping.refolded = whole || this.keeping.refolded === true;
                else this.change(takeFolds(this.state, this.context, view.getFolded(), whole));
            },
            redrawn: ({ kept, popover }) => {
                if (!this.keeping) return this.takeRedraw(kept, popover);
                const earlier = this.keeping.redrawn;
                this.keeping.redrawn = earlier ? { kept: earlier.kept && kept, popover: earlier.popover } : { kept, popover };
            },
            destroyed: () => this.release(),
        });
        setSearchLink(view, {
            get isOpen() {
                return search.isOpen;
            },
            contains: (target) => target instanceof Node && this.contains(target),
            close: () => this.close(),
            keepFolds: () => this.keepFolds(),
            placeLabels: () => {
                if (this.isOpen) port.placeOverlays();
            },
            barRect: () => this.barRect(),
        });
        document.addEventListener(
            'keydown',
            (event) => {
                if (event.defaultPrevented || pageKey(event, this.apple) !== 'open' || !port.ownsKeys()) return;
                event.preventDefault();
                this.open();
            },
            { signal: this.attached.signal },
        );
    }

    get isOpen(): boolean {
        return this.state.open;
    }

    private get host(): SearchHost | null {
        return searchHostOf(this.view);
    }

    // 操作の始めに、図が待たせている配置を済ませる。途中で走ったアプリのコードが図を片付けたら false
    private settle(): boolean {
        return this.port.settle?.() !== false && !this.attached.signal.aborted;
    }

    // 開いている検索の操作の始め。途中で検索が閉じられたときも false (開き直されていても、操作した欄と行は閉じた検索のもの)
    private settleOpen(): boolean {
        const { whileOpen } = this;
        return this.settle() && this.isOpen && this.whileOpen === whileOpen;
    }

    open(): void {
        if (this.attached.signal.aborted || !this.settle()) return;
        if (this.host?.beforeOpen(!this.isOpen) === false) return;
        // 入力の確定で走ったアプリのコードが、図を片付けるか検索を開くことがある
        if (this.attached.signal.aborted) return;
        if (this.isOpen) {
            this.bar?.focus();
            return;
        }
        // 開く前から見えている一致を選ぶのに検索バーの矩形が要るので、先に置く
        if (!this.bar) this.showBar();
        this.change(openSearch(this.state, this.context, this.view.getFolded()));
        // フォーカスの外れた欄の受け口が文書を差し替えることがあるので、開いた状態にしてから移す
        this.bar?.focus();
    }

    close(): void {
        if (!this.isOpen) return;
        const next = closeSearch(this.state, this.corpusNow());
        this.foldsTaken = !isSame(next.closed, [...next.told]);
        this.change(next);
    }

    destroy(): void {
        if (this.attached.signal.aborted) return;
        this.close();
        // 図に当てている途中の知らせの中で外されたときは、閉じる手順がまだ済んでいない
        this.hidePopover(this.opened);
        this.port.listen(null);
        this.release();
    }

    // 図の要素に付けたものを残さず、受け口を全部外す。閉じたことは知らせない
    private release(): void {
        this.state = INITIAL_STATE;
        this.keeping = null;
        // 図を変えている途中に片付けられたら、残りを当てない
        this.stale = true;
        this.clearFigure();
        this.returnFocusLoan();
        this.attached.abort();
        searches.delete(this.view);
        setSearchLink(this.view, null);
    }

    // 配置を済ませる途中で文書が替わったら、押した一致の、替わったあとの鍵で移る。決められなければ移らない
    private pick(pressedKey: HitKey): void {
        const pressed: Press = { key: pressedKey, x: 0, y: 0 };
        this.pressed = pressed;
        const ready = this.settleOpen() && this.pressed === pressed;
        this.pressed = null;
        const { key } = pressed;
        if (ready && key !== null) this.move(() => pick(this.state, this.context, key));
    }

    // 編集の層が入力を確定すると文書が替わることがあるので、移る先はそのあとの状態から決める
    private move(next: () => SearchState): void {
        if (this.host?.beforeMove() !== false) this.change(next());
    }

    // 一覧の行か、検索バーのボタンかチェックボックスか、札を押した。フォーカスが図に残っていると、続けて打ったキーが、画面の外へ出た選択に効くので、
    // 入力欄へ移す。札は移ると外れることがあるので、押す前のフォーカスで決める。図の中のほかの欄に打っている間は奪わない
    private press(act: () => void): void {
        const { root } = this.port;
        const active = focusedIn(root);
        const inFigure = root.contains(active) && this.bar?.element.contains(active) === false;
        act();
        if (inFigure && !isTextEntry(focusedIn(root) ?? document.activeElement)) this.bar?.takeFocus();
    }

    private readonly runKey = (key: SearchKey): void => {
        if (key === 'open') this.open();
        else if (key === 'close') this.close();
        else if (this.settleOpen()) this.move(() => step(this.state, this.context, key === 'next' ? 1 : -1));
    };

    private showBar(): SearchBar {
        const bar = new SearchBar(
            {
                onText: (text) => this.type(text),
                onKey: (key) => this.press(() => this.runKey(key)),
                onPick: (key) => this.press(() => this.pick(key)),
                onSettings: (settings) =>
                    this.press(() => {
                        if (this.settleOpen()) this.change(changeSettings(this.state, this.context, settings));
                    }),
            },
            this.apple,
        );
        bar.fill(this.state.text);
        this.port.root.append(bar.element);
        this.bar = bar;
        this.whileOpen = new AbortController();
        // 開いたときに付けるのは、図に重ねたほかの層が先に付けた受け口のあとに回るため。そちらが受けたキーは defaultPrevented で分かる
        document.addEventListener(
            'keydown',
            (event) => {
                const key = pageKey(event, this.apple);
                if (key === null || key === 'open' || event.defaultPrevented || !this.port.ownsKeys()) return;
                const target = keyTargetIn(this.port.root, event);
                if (isTextEntry(target) || (target instanceof Node && bar.element.contains(target))) return;
                event.preventDefault();
                this.runKey(key);
            },
            { signal: this.whileOpen.signal },
        );
        this.listenPress(bar);
        return bar;
    }

    private type(text: string): void {
        if (!this.settleOpen()) return;
        const next = typeText(this.state, this.context, text);
        // 前後に空白を足しただけなら、見せるものは何も替わらない
        if (next.query === this.state.query) this.state = next;
        else this.change(next);
    }

    // 名前か詳細の入力を開いたまま行か札を押すと、押したところで入力が決まって文書が変わり、離すまでの間に行が並び直すことがある
    // (外からの差し替えでも並び直す)。離した所にほかの行が来ていると click は押した行に届かないので、押したときの一致を覚えておいて、そこへ移る。
    // 入力が決まる前の一致を見るため、図の要素の受け口より先に document で受ける
    private listenPress(bar: SearchBar): void {
        const keyAt = (target: EventTarget | null): HitKey | null => bar.keyAt(target) ?? this.labels.keyAt(target);
        const options = { capture: true, signal: this.whileOpen.signal };
        document.addEventListener(
            'pointerdown',
            (event) => {
                const key = event.button === 0 ? keyAt(targetIn(this.port.root, event)) : null;
                this.pressed = key === null ? null : { key, x: event.clientX, y: event.clientY };
            },
            options,
        );
        document.addEventListener(
            'click',
            (event) => {
                const { pressed } = this;
                this.pressed = null;
                if (!pressed || pressed.key === keyAt(targetIn(this.port.root, event))) return;
                if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > PRESS_SLOP) return;
                const { key } = pressed;
                event.stopPropagation();
                if (key !== null) this.press(() => this.pick(key));
            },
            options,
        );
    }

    private corpusNow(): Corpus {
        if (this.corpus) return this.corpus;
        const shown = this.view.getDocument();
        this.corpus = shown === null ? EMPTY_CORPUS : corpusOf(shown.parsed, shown.model, readHtml);
        return this.corpus;
    }

    private contains(target: Node): boolean {
        return this.bar?.element.contains(target) === true || this.labels.keyAt(target) !== null;
    }

    // 図の文書が差し替わった
    private takeRedraw(kept: boolean, popover: number | null): void {
        const before = this.dropCorpus();
        this.replace(kept ? { kind: 'kept', before } : { kind: 'reset', before, folded: this.view.getFolded() }, popover);
    }

    private dropCorpus(): Corpus {
        const before = this.corpus ?? EMPTY_CORPUS;
        this.corpus = null;
        return before;
    }

    // 替わったあとの文書での状態にする。検索が開いていた吹き出しは、描き直しで閉じたままなら開き直させる (図の側が開き直すこともある)。
    // 使う人が閉じていた吹き出しは開き直さない
    private replace(change: DocumentChange, popover: number | null): void {
        const next = takeDocument(this.state, this.context, change);
        const wasShown = this.opened !== null && this.opened === popover;
        this.opened = wasShown ? (this.port.popover()?.id ?? null) : null;
        this.wanted = wasShown || this.wanted === null ? null : next.member;
        // 前の文書の番号は、新しい文書では別のノードを指すかもしれない
        if (change.kind !== 'kept') this.member = null;
        if (this.pressed?.key) this.pressed.key = followedKey(this.corpusNow(), change, this.pressed.key);
        this.replaced = !this.isOpen ? null : change.kind === 'carried' ? 'edited' : 'outside';
        this.change(next);
    }

    // 編集の層が文書を書き換える前に呼ぶ。書き換えのあとの枝の写し方は、編集の層しか知らない
    private keepFolds(): SearchKeep | null {
        if (!this.isOpen || this.keeping) return null;
        // 描き直したあとでは、書き換える前の文字を集められない
        this.corpusNow();
        const folded = this.view.getFolded();
        const keeping: Keeping = { redrawn: null, refolded: null };
        this.keeping = keeping;
        return {
            restore: (carry) => {
                const isKept = this.keeping === keeping;
                if (isKept) this.keeping = null;
                if (isKept && this.isOpen) {
                    this.replace({ kind: 'carried', before: this.dropCorpus(), carry }, keeping.redrawn?.popover ?? null);
                    return;
                }
                // 描き直しの途中のフックが検索を閉じたか外した。検索がないときと同じに、図の開閉だけを引き継ぐ
                this.view.setFolded(carry(folded));
                if (isKept) this.change(takeDocument(this.state, this.context, { kind: 'carried', before: this.dropCorpus(), carry }));
            },
            cancel: () => {
                if (this.keeping !== keeping) return;
                const { redrawn, refolded } = keeping;
                if (refolded !== null && redrawn?.kept !== false) this.change(takeFolds(this.state, this.context, this.view.getFolded(), refolded));
                this.keeping = null;
                if (redrawn) this.takeRedraw(redrawn.kept, redrawn.popover);
                else this.change(takeDocument(this.state, this.context, { kind: 'kept' }));
            },
        };
    }

    private change(next: SearchState): void {
        if (next === this.state) return;
        this.state = next;
        this.stale = true;
        if (this.applying || this.keeping) return;
        this.applying = true;
        try {
            for (let round = 0; this.stale && round < MAX_ROUNDS; round++) {
                this.stale = false;
                this.apply();
            }
        } finally {
            this.applying = false;
        }
    }

    // 今の状態を図に当てる。順番には意味がある: 検索バーの高さが決まってから移る先を測り、動かし終えてから文字に色を付ける
    private apply(): void {
        const { state, port } = this;
        if (!state.open) {
            if (this.bar) this.finish();
            return;
        }
        const bar = this.bar ?? this.showBar();
        const corpus = this.corpusNow();
        const { at } = position(state);
        const follows = state.visit > this.visited || state.query !== this.shownQuery || state.settings !== this.shownSettings;
        bar.render({ searching: state.query !== '', at, rows: this.rowsNow(corpus), current: state.current, follows, settings: state.settings }, this.space().height);
        this.shownSettings = state.settings;
        port.setMarks(marksOf(state, corpus, port));
        this.moveFigure(corpus);
        if (this.stale) return;
        // 打ち足しただけのときは図を動かさないが、長い吹き出しの中では、見つけた文字の所までスクロールする
        const popover = port.popover();
        if (this.opened !== null && popover?.id === this.opened && this.shownQuery !== state.query) this.revealIn(popover.element);
        this.shownQuery = state.query;
        this.repaint();
        this.labels.sync(insideCounts(corpus, state.hits, shownFolds(state, corpus)));
        // 一覧の高さが変わると、検索バーをよける部品の置き場が変わる
        port.placeOverlays();
    }

    private repaint(): void {
        this.paint.paint(paintTargetsOf(this.state, this.port));
    }

    // 「閉じた枝」の印は図に見える開閉で出す (一致へ移って開いた枝の行には付けない)
    private rowsNow(corpus: Corpus): ResultRow[] {
        const { hits } = this.state;
        const { listed } = this;
        const folded = shownFolds(this.state, corpus);
        if (listed?.corpus === corpus && listed.hits === hits && isSame(listed.folded, [...folded])) return listed.rows;
        const rows = rowsOf(corpus, hits, folded);
        this.listed = { corpus, hits, folded, rows };
        return rows;
    }

    // 開閉、吹き出し、移動のどれかが変わるときだけ、まとめて 1 回で図に頼む。何も変わらないときに頼むと、使う人が動かした枝の動きが切れる
    private moveFigure(corpus: Corpus): void {
        const { state, port, replaced } = this;
        this.replaced = null;
        const folded = shownFolds(state, corpus);
        const refolds = !isSame(folded, this.view.getFolded());
        const moves = state.visit > this.visited;
        const shown = port.popover();
        if (shown?.id !== this.opened) this.opened = null;
        const wanted = this.popoverNode(corpus, folded);
        const popover = this.popoverChange(wanted, moves, shown);
        // 移ったときと描き直したあとは、出したままの吹き出しも、今の図の大きさに合わせ直す
        const refits = this.opened !== null && wanted === this.opened && (moves || replaced !== null);
        if (moves || refolds || refits || popover !== 'keep') {
            const quiet = replaced === 'outside' && !moves;
            // 書き換えのあとの開閉の引き継ぎは、検索がないときの引き継ぎと同じ動きにする
            const edited = replaced === 'edited' && !moves;
            // 吹き出しを合わせるだけなら、使う人が動かした枝の動きを「視差効果を減らす」でも続ける
            const still = (moves || refolds) && matchMedia('(prefers-reduced-motion: reduce)').matches;
            const done = port.travel({
                folded,
                popover,
                // 外からの差し替えでは表示位置を変えない。位置を留めるのは、今の一致がなくなって枝を閉じ直すときだけ
                // (開き直すたびに留めると、差し替えのたびに図が少しずつずれていく)
                hold: edited || (quiet && state.member !== null) ? null : (state.member ?? this.member),
                zoom: moves ? () => this.enlarged() : null,
                fitPopover: refits || typeof popover === 'number' ? (element) => this.fitPopover(element) : null,
                place: moves ? () => this.placed() : null,
                animate: edited || (!quiet && !still),
                quiet,
            });
            if (popover !== 'keep') this.opened = popover !== null && port.popover()?.id === popover ? popover : null;
            // 途中の知らせの中で外された
            if (this.attached.signal.aborted) this.hidePopover(this.opened);
            if (!done) return;
        }
        this.visited = state.visit;
        this.member = state.member;
        this.wanted = wanted;
    }

    // 吹き出しを開いて見せるノード。今の一致が見えていて、吹き出しに出る詳細かタグに一致があるときだけ
    private popoverNode(corpus: Corpus, folded: ReadonlySet<number>): number | null {
        const hit = currentHit(this.state);
        return hit?.kind === 'node' && isInPopover(this.port, hit) ? this.shownNode(corpus, folded) : null;
    }

    // 今の一致のノード。グループか、閉じた枝の中なら null
    private shownNode(corpus: Corpus, folded: ReadonlySet<number>): number | null {
        const hit = currentHit(this.state);
        return hit?.kind !== 'node' || ancestorsOf(corpus, hit.id).some((id) => folded.has(id)) ? null : hit.id;
    }

    // 使う人が開いた吹き出しは、入れ替わるとき以外は閉じない。使う人が閉じた吹き出しは、移り直すか、見せたいノードが変わるまで開き直さない
    private popoverChange(wanted: number | null, moves: boolean, shown: ReturnType<SearchPort['popover']>): number | null | 'keep' {
        if (wanted === null) return this.opened === null ? 'keep' : null;
        if (!moves && wanted === this.wanted) return 'keep';
        return shown?.id === wanted && shown.pinned ? 'keep' : wanted;
    }

    // 検索バーと、検索が開いた吹き出しを閉じ、図を検索の前の見た目に戻す。開閉、表示位置、使う人が開いた吹き出しはそのまま残す。
    // 移っている途中なら、図の側が動き終える
    private finish(): void {
        const { state, foldsTaken, opened } = this;
        this.foldsTaken = false;
        this.returnFocus();
        this.clearFigure();
        this.hidePopover(opened);
        // 受け口の中で開き直されてもよいよう、最後に知らせる。受け口の中で枝が開け閉めされると枠が替わるので、今の一致はそのあとに見る
        if (foldsTaken) this.port.announceFolds();
        if (this.state === state) this.host?.closed(this.shownMatch());
    }

    // 閉じるときに、図に見えている今の一致
    private shownMatch(): ClosedMatch | null {
        const hit = currentHit(this.state);
        if (hit?.kind === 'group') {
            const frame = this.frameOf(hit);
            return frame && { group: hit.group, frame: frame.index };
        }
        const node = this.shownNode(this.corpusNow(), new Set(this.view.getFolded()));
        return node === null ? null : { node };
    }

    // 検索が開いた吹き出しを閉じる。使う人が閉じたか、別の吹き出しに替えていれば何もしない
    private hidePopover(opened: number | null): void {
        if (opened === null || this.port.popover()?.id !== opened) return;
        this.port.travel({ folded: new Set(this.view.getFolded()), popover: null, hold: null, zoom: null, fitPopover: null, place: null, animate: true, quiet: true });
    }

    private clearFigure(): void {
        this.whileOpen.abort();
        this.pressed = null;
        this.bar?.element.remove();
        this.bar = null;
        this.port.setMarks(null);
        this.paint.clear();
        this.labels.clear();
        this.corpus = null;
        this.listed = null;
        this.opened = null;
        this.wanted = null;
        this.member = null;
    }

    // 使う人がほかの欄を打っているときは奪わない
    private returnFocus(): void {
        const { root } = this.port;
        const active = focusedIn(root);
        if (!isFocusNowhere() && (active === null || !this.contains(active))) return;
        if (!root.hasAttribute('tabindex')) this.lendFocus(root);
        root.focus({ preventScroll: true });
    }

    // 図の要素がフォーカスを受けられるように、フォーカスがある間だけ tabindex を付ける。
    // ウィンドウを切り替えただけの blur では、戻ったときに図のフォーカスがなくならないよう外さない
    private lendFocus(root: HTMLElement): void {
        root.tabIndex = -1;
        root.toggleAttribute('data-search-focus', true);
        this.focusLoan = new AbortController();
        root.addEventListener(
            'blur',
            () => {
                if (focusedIn(root) !== root) this.returnFocusLoan();
            },
            { signal: this.focusLoan.signal },
        );
    }

    private returnFocusLoan(): void {
        if (!this.focusLoan) return;
        this.focusLoan.abort();
        this.focusLoan = null;
        const { root } = this.port;
        // アプリがあとから変えた tabindex は、アプリのものとして残す
        if (root.getAttribute('tabindex') === '-1') root.removeAttribute('tabindex');
        root.removeAttribute('data-search-focus');
    }

    // ここから下は画面を測る。移る計算は、図が動き終えた形になっている間に呼ばれる

    private space(): ClientSpace {
        return this.port.space?.() ?? spaceFrom(this.port.area());
    }

    private area(): Area {
        const { width, height } = this.space();
        return { width, height, left: this.host?.leftInset() ?? 0, bar: this.barRect() };
    }

    private barRect(): Rect | null {
        return this.bar && this.rectOf(this.bar.element);
    }

    // 図の領域の左上からの、図の要素の中の px の矩形
    private rectOf(measured: Measurable): Rect {
        return this.space().rect(measured.getBoundingClientRect());
    }

    private isOnScreen(hit: Hit): boolean {
        const rect = hit.kind === 'node' ? this.port.settledRect(hit.id) : this.frameOf(hit)?.label;
        return rect !== undefined && rect !== null && isClear([rect], this.area());
    }

    private frameOf(hit: GroupHit): ReturnType<SearchPort['frameOf']> {
        const { open, closed, member } = this.state;
        const current = this.state.current === hit.key ? member : null;
        // 開くときは、状態を替える前に聞かれるので、使う人の開閉を図から読む
        return this.port.frameOf(hit.group, current ?? memberOf(this.corpusNow(), hit, open ? closed : new Set(this.view.getFolded())));
    }

    // 最初に一致した文字。名前、ノードの中の詳細、グループの名前、タグ、吹き出しの順に見る
    private firstText(hit: NodeHit): { range: Range; inPopover: boolean } | null {
        const popover = this.port.popover();
        const roots = [
            ...nodeRoots(this.state, this.port, hit).map((root) => ({ ...root, inPopover: false })),
            ...(popover?.id === hit.id ? popoverRoots(this.state, this.port, hit, popover.element).map((root) => ({ ...root, inPopover: true })) : []),
        ];
        for (const { root, scope, inPopover } of roots) {
            const [range] = rangesIn(root, scope, this.state.query);
            if (range) return { range, inPopover };
        }
        return null;
    }

    // 文字が小さすぎるときの、一致の中心を動かさずに拡大した表示位置
    private enlarged(): ViewTransform | null {
        const hit = currentHit(this.state);
        const { x, y, k } = this.view.getTransform();
        const target = hit?.kind === 'group' ? this.groupText(hit) : hit && this.nodeText(hit);
        if (!target) return null;
        const scale = readableScale(k, target.fontSize);
        if (scale === k) return null;
        const [cx, cy] = [target.rect.x + target.rect.width / 2, target.rect.y + target.rect.height / 2];
        return { x: cx - ((cx - x) * scale) / k, y: cy - ((cy - y) * scale) / k, k: scale };
    }

    // 名前の文字の大きさはどの枠も同じ
    private groupText(hit: GroupHit): { rect: Rect; fontSize: number } | null {
        const frame = this.frameOf(hit);
        const label = frame?.element.parentElement?.querySelector('.mdag-frame-label');
        return frame && label ? { rect: frame.label, fontSize: fontSizeOf(label) } : null;
    }

    // 一致が吹き出しの中だけなら、名前の文字の大きさで見る (吹き出しは等倍より小さくならない)
    private nodeText(hit: NodeHit): { rect: Rect; fontSize: number } | null {
        const rect = this.port.settledRect(hit.id);
        const content = contentOf(this.port, hit.id);
        if (!rect || !content) return null;
        const first = this.firstText(hit);
        const element = first && !first.inPopover ? first.range.startContainer.parentElement : content;
        return { rect, fontSize: fontSizeOf(element ?? content) };
    }

    // 今の一致を見える所に入れた表示位置。もう全体が見えていれば null
    private placed(): ViewTransform | null {
        const hit = currentHit(this.state);
        if (!hit) return null;
        const area = this.area();
        const { visible, candidates } = hit.kind === 'group' ? this.groupPlace(hit) : this.nodePlace(hit, area);
        if (visible.length === 0 || isClear(visible, area)) return null;
        const move = moveInto(candidates, area);
        const { x, y, k } = this.view.getTransform();
        return { x: x + move.x, y: y + move.y, k };
    }

    // visible は、全体が見えていれば動かさない矩形。candidates は、見える所に入れたい矩形を大きい順に並べたもの。
    // 枠は大きく、毎回動くのを避けるため、名前が見えていれば動かさない
    private groupPlace(hit: GroupHit): { visible: Rect[]; candidates: Rect[] } {
        const frame = this.frameOf(hit);
        return frame ? { visible: [frame.label], candidates: [boundsOf([frame.outline, frame.label]), frame.label] } : { visible: [], candidates: [] };
    }

    private nodePlace(hit: NodeHit, area: Area): { visible: Rect[]; candidates: Rect[] } {
        const box = this.port.settledRect(hit.id);
        if (!box) return { visible: [], candidates: [] };
        const first = this.firstText(hit);
        const text = first && this.rectOf(first.range);
        const shown = this.port.popover();
        const below = shown?.id === hit.id ? this.popoverBelow(hit.id, shown.element) : null;
        if (!shown || !below) return { visible: [box], candidates: [box, ...(text ? [text] : [])] };
        const actual = this.rectOf(shown.element);
        // 吹き出しは図の端で上側に出るか左右に詰められるが、動かしたあとは名前のすぐ下に来るので、その位置で測る
        const settledText = text && (first.inPopover ? shifted(text, { x: below.x - actual.x, y: below.y - actual.y }) : text);
        const both = boundsOf([box, below]);
        // 狭い図では、吹き出しが左へ詰められれば全体が見えるので、箱の幅だけ入ればよい
        const narrowed = below.width <= area.width - 2 * POPOVER_EDGE ? [{ ...both, x: box.x, width: box.width }] : [];
        // 上にも下にも入りきらない吹き出しは、図の端に詰められて名前を隠す。全体が見えていても、名前の下へ出せる所まで動かす
        const covers = actual.y < below.y && actual.y + actual.height > below.name.y;
        return { visible: [box, covers ? below : actual], candidates: [both, ...narrowed, first && !first.inPopover ? box : below, ...(settledText ? [settledText] : [])] };
    }

    // 名前のすぐ下に置いたときの吹き出しの矩形 (図の側の置き方と同じ式)
    private popoverBelow(id: number, popover: HTMLElement): (Rect & { name: Rect }) | null {
        const content = wholeOf(this.port, id);
        if (!content) return null;
        const scale = this.popoverScale();
        const name = this.rectOf(content);
        return { x: name.x - 7 * scale, y: name.y + name.height + 2 * scale, width: popover.offsetWidth * scale, height: popover.offsetHeight * scale, name };
    }

    private popoverScale(): number {
        return Math.max(1, this.view.getTransform().k);
    }

    // 図に収まらない長さの吹き出しだけ、高さに上限を付けて中をスクロールさせる
    private fitPopover(element: HTMLElement): void {
        const id = this.port.popover()?.id;
        if (id === undefined) return;
        const box = this.port.settledRect(id);
        const content = wholeOf(this.port, id);
        if (!box || !content) return;
        element.style.maxHeight = '';
        element.removeAttribute('data-search-tall');
        const scale = this.popoverScale();
        // 測る高さは整数に丸められる。端数を切り上げられると、箱と一緒に入らなくなる
        const room = Math.floor(popoverRoom(this.area(), box, this.rectOf(content), element.offsetWidth * scale, scale) / scale);
        if (element.offsetHeight <= room) return;
        element.style.maxHeight = `${room}px`;
        element.toggleAttribute('data-search-tall', true);
        this.revealIn(element);
    }

    // 長い吹き出しの中を、最初に一致した文字が見える所までスクロールする
    private revealIn(popover: HTMLElement): void {
        const hit = currentHit(this.state);
        if (hit?.kind !== 'node' || !popover.hasAttribute('data-search-tall')) return;
        const range = popoverRoots(this.state, this.port, hit, popover).flatMap(({ root, scope }) => rangesIn(root, scope, this.state.query))[0];
        if (!range) return;
        const text = range.getBoundingClientRect();
        const frame = popover.getBoundingClientRect();
        if (text.top >= frame.top && text.bottom <= frame.bottom) return;
        popover.scrollTop += this.space().lengthY(text.top + text.height / 2 - frame.top - frame.height / 2) / this.popoverScale();
    }
}
