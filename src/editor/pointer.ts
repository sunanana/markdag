// 図の上の押下とクリックを、選択と付け替えと線の操作に読み替える: ノードの押下 (修飾キーなしは選ぶ、修飾キーつきは足す・外す)、
// 何もないところのクリック (選択を解く、合流先を選ぶ途中をやめる。押下も何もないところで始まったものだけ)、線のクリック (線を選ぶ)、
// 何もないところ (枠の内側と線の帯の上を含む) からの主ボタンのドラッグ (矩形選択)、ノードからの主ボタンのドラッグ (付け替え)、
// 選んだノードの点からのドラッグ (1 つなら右下の点で線を引く、2 つ以上なら全体の右の点で合流させる)。図の受け口 (view.addHooks に足すもの) を作り、ドラッグの間だけ window の pointermove と pointerup を受ける。
// どのドラッグも 4px より動いてから始め (図のクリックの判定と同じ)、それまでに離したらクリックとして扱う。
// 矩形は離したときに矩形にかかった (箱が一部でも重なる) ノードを知らせる。付け替えは、ポインタに名前の影を付け、ポインタの下のノードを
// 移す先の枠の相手として知らせ、相手が替わったときだけ、今離したときの結果を聞いて影に出し、離したときにポインタの下のノード
// (ノードの外なら null) を知らせる。
// 線を引くドラッグと合流させるドラッグは、始点のそれぞれからポインタへ集まる線を出し、始点でないポインタの下のノードを枠の相手として知らせ、
// 離したときにポインタの下のノード (ノードの外なら null) を知らせる。枠の相手がいる間、線はそのノードの、離したあとの線が入る所に着ける。
// 付け替えと線のドラッグは、ポインタを動かさずに図だけが動いたとき (パン、ズーム、枝の開閉、図の領域の大きさの変化) も、同じ位置のまま
// 上のことをやり直す (figureMoved)。図が別の文書を描いたか、始点が閉じた枝の中に隠れたら、何も知らせずにやめる。
// どのドラッグも、pointercancel とウィンドウのフォーカスが外れたときは何も知らせずにやめる。Esc でもやめられる (cancelDrag。矩形は、やめたあとに離したときのクリックでも選択を変えない)。
// 指のドラッグと、手のひらと中ボタンと Space のドラッグは図のパンに任せ、矩形にも付け替えにもしない。
// 修飾キーは Shift と ⌘、macOS 以外では Ctrl も。macOS の Ctrl +クリックはブラウザのメニューを出す副ボタンのクリックなので、選択に使わない。
// どのノードを選ぶか (ルートを入れない決まりなど)、どのノードを動かせて、どこへ枠を出すか、離したら何をするかは知らせた先が決める
import type { EdgeTarget, NodeTarget, OutlineNode, PlacedEdge, Rect, ViewListeners } from '../core';
import { LinkPreview, type LinkDraft } from './ui/link-preview';
import { MoveGhost, type MovePreview } from './ui/move-ghost';

interface PointerHandlers {
    // 押下を選択に読み替えるか (GUI 編集のとき)
    editing(): boolean;
    // 選択の道具のドラッグ (何もないところからの矩形選択と、ノードからの付け替え) が効くか
    selectDrag(): boolean;
    // 何もないところのクリックを受けるか (選択を解くか、合流先を選ぶ途中をやめる)
    takesBlankClick(): boolean;
    pressNode(node: OutlineNode, additive: boolean): void;
    // 矩形にかかったノードの id (見えているノードの文書の順)
    boxNodes(ids: number[], additive: boolean): void;
    clickBlank(): void;
    // マウスの位置 (画面の座標) を、図の領域の左上からの、図の要素の中の px (nodeRects と同じ) に直す
    toFigure(clientX: number, clientY: number): { x: number; y: number };
    // 図の領域の大きさ (図の要素の中の px)
    figureSize(): { width: number; height: number };
    // 見えているノードの矩形 (図の領域の左上からの、図の要素の中の px)
    nodeRects(): ReadonlyMap<number, Rect>;
    // 始点のノードから、重ねているノードか、図の領域の左上からの点まで引く途中の線 (相手が図になければ null)
    linkDraft(sources: readonly number[], end: { node: number } | { x: number; y: number }): LinkDraft | null;
    // 押したノードを付け替えで動かすなら、描いている図のそのノード。動かさないノード (ルート、描いている図にないノード) は null
    moveSource(node: OutlineNode): NodeTarget | null;
    // 図が受け取った文書の数 (替わったら、ノードの番号は前の図のもの)
    documentCount(): number;
    // 見えているノードか (閉じた枝の中と、文書にない番号は false)
    isShown(id: number): boolean;
    // ポインタの下のノードに、移す先の枠を出すか
    canDropOn(source: NodeTarget, id: number): boolean;
    // 移す先の枠を付ける相手を替える。null なら枠を外し、previewMove が図に付けた印も元に戻す
    showDropTarget(id: number | null): void;
    // 今 id のノードの上で離したときの結果 (断られる組み合わせなら null)。消える線は図の中に印を付ける
    previewMove(source: NodeTarget, id: number): MovePreview | null;
    // 付け替えのドラッグを離した。id は離した所のノード (ノードの外なら null)
    dropNode(source: NodeTarget, id: number | null): void;
    // 線のクリック (図の線の種類と両端。集約の 1 本か集約点の丸なら集約のキーも)
    clickEdge(edge: EdgeTarget): void;
    // 線を引くドラッグ (始点が 1 つ) か合流させるドラッグ (始点が 2 つ以上) を離した。id は離した所のノード (ノードの外なら null)
    linkTo(sources: readonly NodeTarget[], id: number | null): void;
}

// 押してからこれより動いたらドラッグ (図のクリックの判定と同じ)
const CLICK_SLOP = 4;

// ポインタの位置 (画面の座標)
type PointerPlace = Pick<PointerEvent, 'clientX' | 'clientY'>;

// ドラッグの共通の欄。押した所と今の所、押したときに図が受け取っていた文書の数、ドラッグの間だけ付ける window の受け口を外すもの
interface Press {
    pointerId: number;
    start: PointerPlace;
    last: PointerPlace;
    documents: number;
    listening: AbortController;
}

interface MarqueeDrag extends Press {
    kind: 'marquee';
    additive: boolean;
    // 4px より動いて矩形を出したら、その要素
    element: HTMLDivElement | null;
}

interface MoveDrag extends Press {
    kind: 'move';
    source: NodeTarget;
    // 4px より動いて出した影
    ghost: MoveGhost | null;
    // 移す先の枠を付けているノード
    over: number | null;
}

interface LinkDrag extends Press {
    kind: 'link';
    sources: readonly NodeTarget[];
    // 4px より動いて引く線を出したか
    drawing: boolean;
    // 枠を付けているノード (始点でないポインタの下のノード)
    over: number | null;
}

type Drag = MarqueeDrag | MoveDrag | LinkDrag;

// macOS と iOS か (navigator.platform で見る)。Ctrl+クリックの扱いと、Enter の修飾キーの割り当て (GUI 編集を開くときに 1 回) の両方がこれで見分ける
export function isApplePlatform(): boolean {
    return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

// macOS の Ctrl +主ボタン (ブラウザは副ボタンのクリックとして扱う)
function isSecondaryClick(event: MouseEvent): boolean {
    return event.ctrlKey && isApplePlatform();
}

// 選択に足す・外す修飾キーを押しているか
export function isAdditive(event: MouseEvent): boolean {
    return event.shiftKey || event.metaKey || (event.ctrlKey && !isApplePlatform());
}

// 矩形 (l、t、r、b) と箱が一部でも重なるか
function overlaps(rect: Rect, left: number, top: number, right: number, bottom: number): boolean {
    return rect.x < right && rect.x + rect.width > left && rect.y < bottom && rect.y + rect.height > top;
}

function moved({ start, last }: Pick<Press, 'start' | 'last'>): boolean {
    return Math.hypot(last.clientX - start.clientX, last.clientY - start.clientY) > CLICK_SLOP;
}

export class PointerInput {
    readonly hooks: ViewListeners;
    private drag: Drag | null = null;
    private readonly preview: LinkPreview;
    // 矩形選択を終えた (Esc でやめた) 直後の何もないところのクリック (押した所の近くで離したとき) で、選んだものを解かない
    private marqueeEnded = false;
    // 直前の押下が何もないところ (枠と線の帯とノードの外) で始まったか。何もないところのクリックはこれが true のときだけ受ける。
    // 押下の中の描き直しで押した要素が外れたときや、ノードの端を押して箱の外の近くで離したときは、
    // 図の領域そのものへクリックが届き、図はそれを何もないところのクリックとして渡すため
    private blankPress = false;
    // 直前の押下が集約の 1 本か集約点の丸の上なら、その線 (まとめた線の最初の線) と集約のキー。図の線のクリックは線しか渡さないので、
    // 押下の相手 (CanvasTarget) で集約を見分けて、続くクリックに付ける
    private pressedAggregate: { edge: PlacedEdge; key: string } | null = null;
    // 今の押下のクリックを受けるものと、押した所 (keepClick と redirectPress)。isRedirected は、押下を送り直したか。
    // 離して 'sent' になったら、このあとブラウザが送るクリックを止める
    private slipped: { target: Element; pointerId: number; start: PointerPlace; isRedirected: boolean } | 'sent' | null = null;

    // layer は矩形、影、引く線を描く入れ物で、図の領域と同じ位置と大きさのもの
    constructor(
        private readonly layer: HTMLElement,
        private readonly handlers: PointerHandlers,
        signal: AbortSignal,
    ) {
        this.preview = new LinkPreview(layer);
        signal.addEventListener('abort', () => this.cancel(), { once: true });
        // 押下ごとに決め直す。図の受け口より先に受け、受け口を通らない押下 (開閉の円、重ね置きの要素、図の外) は何もないところにしない
        document.addEventListener(
            'pointerdown',
            () => {
                this.blankPress = false;
                this.slipped = null;
            },
            { capture: true, signal },
        );
        document.addEventListener(
            'click',
            (event) => {
                // キーボードで押したボタンのクリックは detail が 0
                if (this.slipped !== 'sent' || event.detail === 0) return;
                this.slipped = null;
                event.preventDefault();
                event.stopImmediatePropagation();
            },
            { capture: true, signal },
        );
        document.addEventListener('pointerup', (event) => this.clickSlipped(event), { capture: true, signal });
        this.hooks = {
            onNodePointerDown: (node, event) => {
                if (!handlers.editing() || event.button !== 0 || isSecondaryClick(event)) return;
                const additive = isAdditive(event);
                // 付け替えを始めるかは押す前の道具で決める (合流先を押すと道具が戻るが、その押下からは付け替えない)
                const drags = !additive && handlers.selectDrag() && event.pointerType !== 'touch';
                // 修飾キーの押下は文字の選択 (Shift で広げるなど) にしない
                if (additive) event.preventDefault();
                handlers.pressNode(node, additive);
                // 押したことを知らせる中で、アプリが閲覧に替えることがある
                if (!drags || !handlers.editing()) return;
                // 付け替えのドラッグがノードの文字の上を通っても、文字を選ばない (動かさないルートの押下も同じ)
                event.preventDefault();
                const source = handlers.moveSource(node);
                if (source !== null) this.begin({ kind: 'move', ...this.pressOf(event), source, ghost: null, over: null });
            },
            onCanvasPointerDown: (event, target) => {
                this.marqueeEnded = false;
                this.blankPress = target.kind === 'blank';
                this.pressedAggregate = target.kind === 'edge' && target.aggregate !== undefined ? { edge: target.edge, key: target.aggregate } : null;
                if (!handlers.editing() || !handlers.selectDrag() || event.button !== 0 || event.pointerType === 'touch' || isSecondaryClick(event)) return;
                // ドラッグがノードの文字の上を通っても、文字を選ばない
                event.preventDefault();
                this.begin({ kind: 'marquee', ...this.pressOf(event), additive: isAdditive(event), element: null });
            },
            onCanvasClick: (event) => {
                const afterMarquee = this.marqueeEnded;
                const fromBlank = this.blankPress;
                this.marqueeEnded = false;
                this.blankPress = false;
                if (!fromBlank || afterMarquee || !handlers.editing() || !handlers.takesBlankClick() || isAdditive(event) || isSecondaryClick(event)) return;
                handlers.clickBlank();
            },
            onEdgeClick: (edge) => {
                const pressed = this.pressedAggregate;
                this.pressedAggregate = null;
                if (!handlers.editing()) return;
                handlers.clickEdge(pressed !== null && pressed.edge === edge ? { ...edge.edge, aggregate: pressed.key } : edge.edge);
            },
        };
    }

    // 点の押下から、線を引くドラッグ (始点が 1 つ) か合流させるドラッグ (始点が 2 つ以上) を始める
    beginLink(event: PointerEvent, sources: readonly NodeTarget[]): void {
        if (sources.length === 0) return;
        this.begin({ kind: 'link', ...this.pressOf(event), sources: [...sources], drawing: false, over: null });
    }

    // 押した瞬間に target が動いて、ポインタの下から外れることがある。外れるとブラウザは、離したときの click を、そこに見えているものへ送るので、
    // 押した所で離したら代わりに target へ送る。event はその押下
    keepClick(target: Element, event: PointerEvent): void {
        if (event.button !== 0 || isSecondaryClick(event)) return;
        this.slipped = { target, pointerId: event.pointerId, start: { clientX: event.clientX, clientY: event.clientY }, isRedirected: false };
    }

    // ブラウザが別のものへ届けている途中の押下 event を止めて、target が押されたことにする。離したときのクリックも target へ送る
    redirectPress(target: Element, event: PointerEvent): void {
        if (event.button !== 0 || isSecondaryClick(event)) return;
        event.stopImmediatePropagation();
        if (!target.dispatchEvent(new PointerEvent(event.type, event))) event.preventDefault();
        this.slipped = { target, pointerId: event.pointerId, start: { clientX: event.clientX, clientY: event.clientY }, isRedirected: true };
    }

    private clickSlipped(event: PointerEvent): void {
        const { slipped } = this;
        if (slipped === null || slipped === 'sent' || slipped.pointerId !== event.pointerId) return;
        const { target, start, isRedirected } = slipped;
        this.slipped = null;
        // 押している間に描き直して外れたものには送らない
        if (!target.isConnected || moved({ start, last: event })) return;
        const { clientX, clientY } = event;
        // 上で離したなら、ブラウザが送る (押下を送り直したときは、初めに届けたものを押した相手と見ているので、送らない)。指の pointerup は離した所によらず押した相手に届くので (押した相手がポインタをつかまえている)、
        // そのときは離した所に見えているもので決める
        const [released] = event.composedPath();
        const isCaptured = released instanceof Element && released.hasPointerCapture(event.pointerId);
        const under = isCaptured ? (target.getRootNode() as Document | ShadowRoot).elementFromPoint(clientX, clientY) : released;
        if (!isRedirected && under instanceof Node && target.contains(under)) return;
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX, clientY }));
        this.slipped = 'sent';
    }

    // ドラッグの途中なら、何も知らせずにやめる (矩形は選ばず、付け替えは移す先の枠と影を、線は引く線と枠を外す)
    cancel(): void {
        const drag = this.discard();
        if (drag && drag.kind !== 'marquee' && drag.over !== null) this.handlers.showDropTarget(null);
    }

    // 図の中でノードが動いたか、図が別の文書を描いた (描いている途中を含む)。矩形選択は、囲む所が図でなくポインタで決まるので、そのまま続ける
    figureMoved(): void {
        const { drag } = this;
        if (!drag || drag.kind === 'marquee') return;
        // 枠と点線は図の側が文書の差し替えで捨てているので、描いている途中の図には何も頼まない
        if (!this.isCurrent(drag)) {
            this.discard();
            return;
        }
        const sources = drag.kind === 'move' ? [drag.source] : drag.sources;
        if (!sources.every(({ id }) => this.handlers.isShown(id))) this.cancel();
        else this.follow(drag);
    }

    // ドラッグをやめて、編集の層で出したものと受け口を外す。図に付けた枠と点線は残る
    private discard(): Drag | null {
        const { drag } = this;
        if (!drag) return null;
        this.drag = null;
        drag.listening.abort();
        if (drag.kind === 'marquee') drag.element?.remove();
        else if (drag.kind === 'move') drag.ghost?.remove();
        else this.preview.hide();
        return drag;
    }

    // 矩形選択のドラッグ (押しただけで、まだ動かしていないものを含む) の途中か
    get marqueeing(): boolean {
        return this.drag?.kind === 'marquee';
    }

    // 矩形選択、付け替え、線を引くか合流させるドラッグ (押しただけで、まだ動かしていないものを含む) の途中か
    get dragging(): boolean {
        return this.drag !== null;
    }

    // ドラッグ (押しただけで、まだ動かしていないものを含む) の途中ならやめて true。矩形は選ばず、そのあと離しても何もないところのクリックにしない
    cancelDrag(): boolean {
        if (this.drag === null) return false;
        if (this.drag.kind === 'marquee') this.marqueeEnded = true;
        this.cancel();
        return true;
    }

    // 図が、ドラッグを始めたときの文書のままか。枠と点線を外したことに反応して、アプリが文書を替えることがある
    private isCurrent(drag: Drag): boolean {
        return this.handlers.documentCount() === drag.documents;
    }

    private pressOf(event: PointerEvent): Press {
        const { pointerId, clientX, clientY } = event;
        const place = { clientX, clientY };
        return { pointerId, start: place, last: place, documents: this.handlers.documentCount(), listening: new AbortController() };
    }

    private begin(drag: Drag): void {
        this.cancel();
        this.drag = drag;
        const { signal } = drag.listening;
        window.addEventListener(
            'pointermove',
            (move) => {
                if (move.pointerId !== drag.pointerId) return;
                drag.last = { clientX: move.clientX, clientY: move.clientY };
                this.follow(drag);
            },
            { signal },
        );
        window.addEventListener(
            'pointerup',
            (up) => {
                if (up.pointerId !== drag.pointerId) return;
                const isStill = up.clientX === drag.last.clientX && up.clientY === drag.last.clientY;
                drag.last = { clientX: up.clientX, clientY: up.clientY };
                if (drag.kind === 'marquee') this.finish(drag);
                else if (drag.kind === 'move') this.drop(drag, isStill);
                else this.release(drag, isStill);
            },
            { signal },
        );
        window.addEventListener(
            'pointercancel',
            (cancel) => {
                if (cancel.pointerId === drag.pointerId) this.cancel();
            },
            { signal },
        );
        // ページや、図を入れた枠がスクロールすると、図の領域の中では何も動かずに、ポインタの下のノードが替わる
        const scrolled = (): void => this.figureMoved();
        window.addEventListener('scroll', scrolled, { capture: true, signal });
        // ShadowRoot の中のスクロールは window に届かないので、図を含む ShadowRoot のどれでも受ける
        for (let tree = this.layer.getRootNode(); tree instanceof ShadowRoot; tree = tree.host.getRootNode()) tree.addEventListener('scroll', scrolled, { capture: true, signal });
        // ウィンドウのフォーカスが外れたら (離したことが届かないことがあるので) やめる
        window.addEventListener('blur', () => this.cancel(), { signal });
    }

    // ドラッグの途中の絵を、ポインタの今の所に合わせる
    private follow(drag: Drag): void {
        if (drag.kind === 'marquee') this.extend(drag);
        else if (drag.kind === 'move') this.carry(drag);
        else this.stretch(drag);
    }

    // ポインタの位置を、図の領域の左上からの、図の要素の中の px にする
    private local({ clientX, clientY }: PointerPlace): { x: number; y: number } {
        return this.handlers.toFigure(clientX, clientY);
    }

    // 押した所と今の所を角とする矩形 (図の領域の左上からの、図の要素の中の px)
    private areaOf({ start, last }: MarqueeDrag): { left: number; top: number; right: number; bottom: number } {
        const [from, to] = [this.local(start), this.local(last)];
        return { left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y) };
    }

    private extend(drag: MarqueeDrag): void {
        if (!drag.element) {
            if (!moved(drag)) return;
            drag.element = document.createElement('div');
            drag.element.className = 'mdag-editor-marquee';
            this.layer.append(drag.element);
        }
        const area = this.areaOf(drag);
        Object.assign(drag.element.style, {
            left: `${area.left}px`,
            top: `${area.top}px`,
            width: `${area.right - area.left}px`,
            height: `${area.bottom - area.top}px`,
        });
    }

    private finish(drag: MarqueeDrag): void {
        const drawn = drag.element !== null;
        this.cancel();
        if (!drawn) return;
        this.marqueeEnded = true;
        const { left, top, right, bottom } = this.areaOf(drag);
        const hits = [...this.handlers.nodeRects()].flatMap(([id, rect]) => (overlaps(rect, left, top, right, bottom) ? [id] : []));
        this.handlers.boxNodes(hits, drag.additive);
    }

    // ポインタの下のノード (図の領域の左上からの座標で、箱の矩形の中)。ノードの外なら null。
    // 図の領域の外も null (パンで領域の外に出ているノードは見えないので、その上で離しても相手にしない)
    private nodeAt(point: { x: number; y: number }): number | null {
        const area = this.handlers.figureSize();
        if (point.x < 0 || point.y < 0 || point.x > area.width || point.y > area.height) return null;
        for (const [id, rect] of this.handlers.nodeRects()) {
            if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) return id;
        }
        return null;
    }

    // 付け替えのドラッグの途中: 影をポインタに付け、ポインタの下のノードが移せる先なら枠を付けて、離したときの結果を影に出す
    private carry(drag: MoveDrag): void {
        if (!drag.ghost) {
            if (!moved(drag)) return;
            drag.ghost = new MoveGhost(this.layer, drag.source.refText);
        }
        const point = this.local(drag.last);
        const id = this.nodeAt(point);
        const over = id !== null && this.handlers.canDropOn(drag.source, id) ? id : null;
        if (over !== drag.over) {
            // 相手を先に覚える。知らせた先が図の見た目を替え、図が動いた知らせが入れ子に来ても、同じ相手をもう 1 度知らせない
            drag.over = over;
            this.handlers.showDropTarget(over);
            drag.ghost.show(over === null ? null : this.handlers.previewMove(drag.source, over));
        }
        drag.ghost.place(point, this.handlers.figureSize());
    }

    // 付け替えのドラッグを離した: 枠と影を外してから、離した所のノードを知らせる。動かす前 (4px まで) ならクリックなので何もしない
    private drop(drag: MoveDrag, isStill: boolean): void {
        const started = drag.ghost !== null;
        const id = this.releasedOn(drag, isStill);
        this.cancel();
        if (started && this.isCurrent(drag)) this.handlers.dropNode(drag.source, id);
    }

    // 離した所のノード。最後に動いた所で離した (isStill) なら、枠を付けている相手にする。ページの中で図の位置だけがずれると、
    // 何も届かないままポインタの下のノードが替わり、見せていた結果と違うことが起きるため
    private releasedOn(drag: MoveDrag | LinkDrag, isStill: boolean): number | null {
        return (isStill ? drag.over : null) ?? this.nodeAt(this.local(drag.last));
    }

    // 線のドラッグの途中: 始点のそれぞれからポインタへ線を引く。ポインタの下のノードが始点でなければ、枠を付け、線をそのノードに着ける
    private stretch(drag: LinkDrag): void {
        if (!drag.drawing) {
            if (!moved(drag)) return;
            drag.drawing = true;
        }
        const point = this.local(drag.last);
        const id = this.nodeAt(point);
        const over = id !== null && !drag.sources.some((source) => source.id === id) ? id : null;
        const draft = this.handlers.linkDraft(drag.sources.map((source) => source.id), over === null ? point : { node: over });
        if (draft) this.preview.show(draft);
        if (over === drag.over) return;
        drag.over = over;
        this.handlers.showDropTarget(over);
    }

    // 線のドラッグを離した: 引く線と枠を外してから、離した所のノードを知らせる。動かす前 (4px まで) なら何もしない
    private release(drag: LinkDrag, isStill: boolean): void {
        const started = drag.drawing;
        const id = this.releasedOn(drag, isStill);
        this.cancel();
        if (started && this.isCurrent(drag)) this.handlers.linkTo(drag.sources, id);
    }
}
