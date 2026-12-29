// DOM のない単体テストで使う偽物。検索が読む HTML の代わりの木と、それを名前と詳細に持つ文書、検索が触る所だけを持つ頁と要素、
// 検索を付ける相手の図。
// 要素の名前は本物の DOM と同じ形にする: HTML の要素は大文字、svg と math は書いたまま (小文字)
import { vi } from 'vitest';
import { emptyModel, type GraphModel, type GroupDef } from '../src/model/model';
import type { Rect } from '../src/layout/layout';
import type { NodeTag, OutlineNode, ParsedDocument } from '../src/parse/document';
import { corpusOf, type Corpus, type ReadHtml } from '../src/search/find';
import type { RunNode } from '../src/search/runs';
import { setSearchPort, type SearchListener, type SearchMarks, type SearchPort, type ShownPlaces, type Travel } from '../src/view/search-port';
import type { MarkdagView, ViewTransform } from '../src/view/view';

export type Child = RunNode | string;

const childrenOf = (children: readonly Child[]): RunNode[] => children.map((child) => (typeof child === 'string' ? text(child) : child));

// 属性の名前と値。値のない属性は空の文字
type Attributes = Readonly<Record<string, string>>;
// 本物の要素と同じ、属性を読む口を持つ
type TreeElement = RunNode & { hasAttribute(name: string): boolean; getAttribute(name: string): string | null };

function element(nodeName: string, attrs: Attributes, children: readonly Child[]): TreeElement {
    const names = (attrs.class ?? '').split(/\s+/).filter((name) => name !== '');
    return {
        nodeType: 1,
        nodeName,
        nodeValue: null,
        childNodes: childrenOf(children),
        classList: { contains: (name) => names.includes(name) },
        hasAttribute: (name) => name in attrs,
        getAttribute: (name) => attrs[name] ?? null,
    };
}

export const text = (value: string): RunNode => ({ nodeType: 3, nodeName: '#text', nodeValue: value, childNodes: [] });
export const comment = (value: string): RunNode => ({ nodeType: 8, nodeName: '#comment', nodeValue: value, childNodes: [] });
export const fragment = (...children: Child[]): RunNode => ({ nodeType: 11, nodeName: '#document-fragment', nodeValue: null, childNodes: childrenOf(children) });
export const el = (name: string, attrs: Attributes = {}, ...children: Child[]): RunNode => element(name.toUpperCase(), attrs, children);
// svg と math、およびその中の要素
export const foreign = (name: string, attrs: Attributes = {}, ...children: Child[]): RunNode => element(name, attrs, children);

export interface DocRow {
    // 親の番号 (1 始まり)。ルートは null
    parent: number | null;
    // 名前の中身。省くと文字のないノード
    name?: Child | Child[];
    // 詳細の中身。解析の結果と同じく、名前の HTML の終わりにも引用ブロックとして入る
    details?: Child | Child[];
    // [キー, ...値]
    tags?: Array<[string, ...string[]]>;
    refId?: string;
}

export interface DocGroup {
    id: string;
    label?: string;
    boundary?: boolean;
    // 省くと色を持ち、ノードの右に名前が文字で出ない
    color?: string | null;
    // 所属するノードの番号。配下への継承を済ませた形で書く
    members: number[];
}

const listOf = (value: Child | Child[] | undefined): Child[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
const plainText = (node: RunNode): string => (node.nodeType === 3 ? (node.nodeValue ?? '') : Array.from(node.childNodes, plainText).join(''));

// 手で書いた行から、解析の結果とモデルと、HTML を偽物の木に替える関数を作る。行は文書の順で、1 行目の番号が 1
export function docOf(rows: readonly DocRow[], groups: readonly DocGroup[] = []): { parsed: ParsedDocument; model: GraphModel; read: ReadHtml } {
    const trees = new Map<string, RunNode>();
    const nodes: OutlineNode[] = [];
    rows.forEach((row, index) => {
        const id = index + 1;
        const name = listOf(row.name);
        const details = row.details === undefined ? null : `<p>詳細 ${id}</p>`;
        const html = `<span>名前 ${id}</span>`;
        trees.set(html, fragment(...name, ...(details === null ? [] : ['\n', el('blockquote', { class: 'mdag-details' }, ...listOf(row.details))])));
        if (details !== null) trees.set(details, fragment(...listOf(row.details)));
        nodes.push({
            id,
            parent: row.parent,
            depth: row.parent === null ? 1 : (nodes[row.parent - 1]?.depth ?? 0) + 1,
            html,
            refText: plainText(fragment(...name)).trim(),
            refId: row.refId ?? null,
            groups: [],
            tags: (row.tags ?? []).map(([key, ...values]): NodeTag => ({ key, values, at: { line: id, column: 1, length: 1 } })),
            milestone: false,
            foldHint: 0,
            lines: null,
            task: null,
            details,
        });
    });
    const model: GraphModel = {
        ...emptyModel(),
        groups: groups.map(({ id, label, boundary, color = '#3b7dd8' }): GroupDef => ({ id, label: label ?? id, color, boundary: boundary ?? true, defined: true })),
        groupsOf: new Map(nodes.map(({ id }) => [id, groups.filter(({ members }) => members.includes(id)).map((group) => group.id)])),
        tagsOf: new Map(nodes.map(({ id, tags }) => [id, tags])),
    };
    const read: ReadHtml = (html) => {
        const tree = trees.get(html);
        if (tree === undefined) throw new Error(`文書にない HTML を読もうとした: ${html}`);
        return tree;
    };
    return { parsed: { nodes, frontmatter: {}, extracted: true, styleUrls: [], taskIcons: null }, model, read };
}

// 手で書いた行の文書の、検索が覚える文字
export const corpusFrom = (rows: readonly DocRow[], groups: readonly DocGroup[] = []): Corpus => {
    const { parsed, model, read } = docOf(rows, groups);
    return corpusOf(parsed, model, read);
};

// 種を固定した乱数 (mulberry32)。0 以上 max 未満の整数を返す
export function seededInts(seed: number): (max: number) => number {
    let state = seed >>> 0;
    return (max) => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = Math.imul(state ^ (state >>> 15), state | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * max);
    };
}

// ---- 頁と要素 ----
// 文字の木は上の偽物と同じ形なので、文字を探す処理にそのまま渡せる。見た目と配置は持たず、どの要素も同じ矩形を答える
// (大きさ、重なり、実際のフォーカスの移り方で決まることは、ここでは確かめられない)。矩形から計算することを確かめるテストは、矩形を手で入れる

interface Listener {
    type: string;
    handle: (event: FakeEvent) => void;
    capture: boolean;
    signal: AbortSignal | undefined;
}

export interface FakeEvent {
    readonly type: string;
    readonly target: FakeNode;
    currentTarget: FakeNode | null;
    defaultPrevented: boolean;
    stopped: boolean;
    preventDefault(): void;
    stopPropagation(): void;
    stopImmediatePropagation(): void;
}

let page: FakeDocument;

export class FakeNode implements RunNode {
    parentElement: FakeElement | null = null;
    readonly childNodes: FakeNode[] = [];
    private listeners: Listener[] = [];

    constructor(
        readonly nodeType: number,
        readonly nodeName: string,
        readonly nodeValue: string | null = null,
    ) {}

    // まだ外れていない受け口の数
    get listening(): number {
        return this.listeners.filter(({ signal }) => !signal?.aborted).length;
    }
    get textContent(): string {
        return this.nodeValue ?? this.childNodes.map((child) => child.textContent).join('');
    }
    addEventListener(type: string, handle: (event: FakeEvent) => void, options: boolean | AddEventListenerOptions = {}): void {
        const { capture = false, signal } = typeof options === 'boolean' ? { capture: options } : options;
        this.listeners.push({ type, handle, capture, signal });
    }
    removeEventListener(type: string, handle: (event: FakeEvent) => void): void {
        this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.handle !== handle);
    }
    hear(event: FakeEvent, capture: boolean): void {
        event.currentTarget = this;
        for (const listener of [...this.listeners]) if (listener.type === event.type && listener.capture === capture && !listener.signal?.aborted) listener.handle.call(this, event);
    }
    contains(other: unknown): boolean {
        for (let node = other instanceof FakeNode ? other : null; node; node = node.parentElement) if (node === this) return true;
        return false;
    }
    // フォーカスのある要素を外すと、ブラウザと同じにフォーカスがどこにもなくなる
    remove(): void {
        if (this.parentElement === null) return;
        if (this.contains(page.activeElement)) page.activeElement = page.body;
        const siblings = this.parentElement.childNodes;
        siblings.splice(siblings.indexOf(this), 1);
        this.parentElement = null;
    }
}

export class FakeElement extends FakeNode {
    className = '';
    value = '';
    checked = false;
    hidden = false;
    disabled = false;
    type = '';
    id = '';
    title = '';
    isContentEditable = false;
    offsetTop = 0;
    offsetWidth = 0;
    offsetHeight = 0;
    scrollWidth = 100;
    scrollHeight = 20;
    clientLeft = 0;
    clientTop = 0;
    clientWidth = 800;
    clientHeight = 600;
    // 手で入れた画面の矩形。なければどの要素も同じ矩形を答える
    rect: Rect | null = null;
    readonly dataset: Record<string, string> = {};
    readonly style: Record<string, unknown> = { setProperty: () => undefined, removeProperty: () => undefined };
    private readonly attributes = new Map<string, string>();
    private scrolled = 0;

    constructor(nodeName = 'DIV', className = '', ...children: Array<FakeNode | string>) {
        super(1, nodeName);
        this.className = className;
        this.append(...children);
    }

    get classList(): { contains(name: string): boolean; add(name: string): void; remove(name: string): void; toggle(name: string, force?: boolean): void } {
        const names = (): string[] => this.className.split(/\s+/).filter((name) => name !== '');
        const set = (name: string, on: boolean): void => void (this.className = [...names().filter((item) => item !== name), ...(on ? [name] : [])].join(' '));
        return {
            contains: (name) => names().includes(name),
            add: (name) => set(name, true),
            remove: (name) => set(name, false),
            toggle: (name, force) => set(name, force ?? !names().includes(name)),
        };
    }
    get children(): FakeElement[] {
        return this.childNodes.filter((child) => child instanceof FakeElement);
    }
    get firstChild(): FakeNode | null {
        return this.childNodes[0] ?? null;
    }
    get nextSibling(): FakeNode | null {
        const siblings = this.parentElement?.childNodes ?? [];
        return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    override get textContent(): string {
        return super.textContent;
    }
    override set textContent(value: string) {
        this.replaceChildren(...(value === '' ? [] : [value]));
    }
    // svg の文字の幅。字の数だけで決める (図は、枠のラベルの幅を配置に渡す)
    getComputedTextLength(): number {
        return this.textContent.length * 8;
    }
    getBBox(): Rect {
        return { x: 0, y: 0, width: this.getComputedTextLength(), height: 12 };
    }
    // 要素の中身を HTML の文字で入れると、何も入らない (文字は文字として入れる決まりから外れたら、中身がなくなって分かる)
    set innerHTML(_html: string) {
        this.replaceChildren();
    }
    // ブラウザは、0 より小さい値を 0 にする
    get scrollTop(): number {
        return this.scrolled;
    }
    set scrollTop(value: number) {
        this.scrolled = Math.max(0, value);
    }
    get tabIndex(): number {
        return Number(this.getAttribute('tabindex') ?? -1);
    }
    set tabIndex(value: number) {
        this.setAttribute('tabindex', String(value));
    }

    append(...nodes: Array<FakeNode | string>): void {
        for (const node of nodes) this.insertBefore(typeof node === 'string' ? new FakeNode(3, '#text', node) : node, null);
    }
    insertBefore(node: FakeNode, place: FakeNode | null): void {
        node.remove();
        node.parentElement = this;
        this.childNodes.splice(place === null ? this.childNodes.length : this.childNodes.indexOf(place), 0, node);
    }
    prepend(node: FakeNode): void {
        this.insertBefore(node, this.firstChild);
    }
    replaceChildren(...nodes: Array<FakeNode | string>): void {
        for (const child of [...this.childNodes]) child.remove();
        this.append(...nodes);
    }
    setAttribute(name: string, value: string): void {
        if (name === 'class') this.className = value;
        else this.attributes.set(name, value);
    }
    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }
    hasAttribute(name: string): boolean {
        return this.attributes.has(name);
    }
    removeAttribute(name: string): void {
        this.attributes.delete(name);
    }
    toggleAttribute(name: string, force: boolean): void {
        if (force) this.attributes.set(name, '');
        else this.attributes.delete(name);
    }
    // 読める書き方は、1 つの要素の、タグの名前、クラスの名前、属性 (「path.a[data-key="b"]」、「.a, .b」) だけ。
    // ほかの書き方 (子孫、:hover など) はどの要素にも当たらない
    matches(selector: string): boolean {
        return selector.split(',').some((part) => {
            const [whole, tag = '', classes = '', attributes = ''] = /^([\w-]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/.exec(part.trim()) ?? [];
            if (!whole) return false;
            return (
                (tag === '' || tag.toLowerCase() === this.nodeName.toLowerCase()) &&
                classes.split('.').every((name) => name === '' || this.classList.contains(name)) &&
                [...attributes.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, name = '', value]) => {
                    const inData = name.startsWith('data-') ? this.dataset[name.slice(5).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())] : undefined;
                    const own = this.attributes.get(name) ?? inData;
                    return own !== undefined && (value === undefined || value === own);
                })
            );
        });
    }
    closest(selector: string): FakeElement | null {
        return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
    }
    // 直下だけを指す「:scope > .a」も読める
    querySelectorAll(selector: string): FakeElement[] {
        const [scoped, direct] = /^:scope > (.+)$/.exec(selector) ?? [];
        if (scoped !== undefined) return this.children.filter((child) => child.matches(direct ?? ''));
        return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector: string): FakeElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }
    getBoundingClientRect(): object {
        const { x, y, width, height } = this.rect ?? { x: 0, y: 0, width: 800, height: 600 };
        return { x, y, left: x, top: y, right: x + width, bottom: y + height, width, height };
    }
    after(node: FakeNode): void {
        this.parentElement?.insertBefore(node, this.nextSibling);
    }
    getAnimations(): never[] {
        return [];
    }
    scrollTo(): void {}
    focus(): void {
        const before = page.activeElement;
        page.activeElement = this;
        if (before !== null && before !== this) fire(before, 'blur', { relatedTarget: this });
    }
    select(): void {}
}

// 図の線、枠、開閉の丸の要素
class FakeSvgElement extends FakeElement {}

class FakeDocument extends FakeNode {
    readonly documentElement = new FakeElement('HTML');
    readonly body = new FakeElement('BODY');
    activeElement: FakeElement | null = this.body;

    // read は、文書を差し替えるテストが新しい文書のものに替える
    constructor(public read: ReadHtml) {
        super(9, '#document');
    }
    createElement(name: string): FakeElement | FakeTemplate {
        return name === 'template' ? new FakeTemplate(this.read) : new FakeElement(name.toUpperCase());
    }
    createElementNS(_namespace: string, name: string): FakeElement {
        return new FakeSvgElement(name);
    }
    createTextNode(value: string): FakeNode {
        return new FakeNode(3, '#text', value);
    }
    createRange(): FakeRange {
        return new FakeRange();
    }
}

// HTML を読む代わりに、手で書いた木を返す
class FakeTemplate {
    content: RunNode | null = null;
    constructor(private readonly read: ReadHtml) {}
    set innerHTML(html: string) {
        this.content = this.read(html);
    }
}

interface RangeEnds {
    startContainer: RunNode;
    startOffset: number;
    endContainer: RunNode;
    endOffset: number;
}

// 端の文字のノードと位置だけを覚える
class FakeRange implements RangeEnds {
    startContainer: RunNode = page;
    startOffset = 0;
    endContainer: RunNode = page;
    endOffset = 0;
    setStart(node: RunNode, at: number): void {
        this.startContainer = node;
        this.startOffset = at;
    }
    setEnd(node: RunNode, at: number): void {
        this.endContainer = node;
        this.endOffset = at;
    }
}

// 作ったあとに端が変わらない範囲。頁の書き換えを追わないので、たくさん登録しても重くならない
export class FakeStaticRange implements RangeEnds {
    readonly startContainer: RunNode;
    readonly startOffset: number;
    readonly endContainer: RunNode;
    readonly endOffset: number;
    constructor({ startContainer, startOffset, endContainer, endOffset }: RangeEnds) {
        this.startContainer = startContainer;
        this.startOffset = startOffset;
        this.endContainer = endContainer;
        this.endOffset = endOffset;
    }
}

// 色の付いた範囲の文字。どちらの種類の範囲でも読む。端が 1 つの文字のノードの中にあるときだけ、文字に直せる
export function textIn(range: object): string {
    const { startContainer, startOffset, endContainer, endOffset } = range as RangeEnds;
    if (startContainer !== endContainer) throw new Error('2 つの文字のノードにまたがる範囲');
    return (startContainer.nodeValue ?? '').slice(startOffset, endOffset);
}

export class FakeHighlight extends Set<object> {
    priority = 0;
}

class FakeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

export interface FakePage {
    readonly document: FakeDocument;
    // 文字の色の登録。名前ごとの、色の付いた範囲
    readonly highlights: Map<string, FakeHighlight>;
}

// 頁の全部を偽物に差し替える。使ったテストは、終わりに vi.unstubAllGlobals で戻す
export function openFakePage(read: ReadHtml): FakePage {
    page = new FakeDocument(read);
    const highlights = new Map<string, FakeHighlight>();
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('navigator', { platform: 'MacIntel', maxTouchPoints: 0 });
    vi.stubGlobal('Node', FakeNode);
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('SVGElement', FakeSvgElement);
    vi.stubGlobal('ResizeObserver', FakeObserver);
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('StaticRange', FakeStaticRange);
    vi.stubGlobal('CSS', { highlights });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    return { document: page, highlights };
}

export interface FakeFrames {
    // まだ走っていない、予約されたコマの数
    readonly pending: number;
    // これまでに予約された数
    readonly asked: number;
    // 時計を進め、その間に来るコマを順に走らせる
    advance(ms: number): void;
}

// 時計とコマを偽物に替え、実時間を待たずに進める。コマは 10 ミリ秒ごとに来る。頁を偽物にしたあとで呼ぶ
export function openFakeFrames(): FakeFrames {
    const FRAME = 10;
    let now = 1000;
    let asked = 0;
    let waiting = new Map<number, (time: number) => void>();
    let due = waiting;
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('requestAnimationFrame', (run: (time: number) => void) => {
        asked += 1;
        waiting.set(asked, run);
        return asked;
    });
    // 同じコマで先に走った処理からも取り消せる
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void (waiting.delete(id) || due.delete(id)));
    return {
        get pending() {
            return waiting.size;
        },
        get asked() {
            return asked;
        },
        advance(ms) {
            const end = now + ms;
            while (now + FRAME <= end) {
                now += FRAME;
                due = waiting;
                waiting = new Map();
                for (const run of due.values()) run(now);
            }
            now = end;
        },
    };
}

// 出来事を、外側の先に受ける口から相手へ、相手から外側へ伝える。頁につながない要素からも document まで届く
export function fire(target: FakeNode, type: string, fields: object = {}): FakeEvent {
    const event: FakeEvent = {
        type,
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault: () => void (event.defaultPrevented = true),
        stopPropagation: () => void (event.stopped = true),
        stopImmediatePropagation: () => void (event.stopped = true),
        currentTarget: null,
        ...fields,
    };
    const path: FakeNode[] = [];
    if (type !== 'blur') for (let node = target.parentElement; node; node = node.parentElement) path.push(node);
    if (type !== 'blur' && target !== page) path.push(page);
    for (const node of [target, ...path].reverse()) if (!event.stopped) node.hear(event, true);
    for (const node of [target, ...path]) if (!event.stopped) node.hear(event, false);
    return event;
}

export const press = (target: FakeNode, key: string, fields: object = {}): FakeEvent =>
    fire(target, 'keydown', { key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, keyCode: 0, ...fields });

// ---- 検索を付ける相手の図 ----

// 検索と図の間の口だけを持つ、描かない図。検索が頼んだことを順に覚え、開閉と吹き出しだけを当てる
export class FakeFigure {
    readonly root = new FakeElement('DIV', 'markdag');
    readonly nodes = new Map<number, FakeElement>();
    readonly travels: Travel[] = [];
    readonly overlays: Array<{ element: FakeElement; options: { target: { node: number }; readonly place: string; readonly gap: number } }> = [];
    folded: ReadonlySet<number>;
    marks: SearchMarks | null = null;
    popover: { id: number; pinned: boolean; byUser: boolean; element: FakeElement } | null = null;
    listener: SearchListener | null = null;
    ownsKeys = true;
    direction: 'LR' | 'TB' = 'LR';
    transform: ViewTransform = { x: 0, y: 0, k: 1 };
    foldGap = 20;
    announced = 0;
    droppedLayers = 0;
    onPlaceOverlays: () => void = () => undefined;
    // そのノードを含む枠が、描いた順で何番目か。枠が出ていなければ null
    frameIndex: (group: string, member: number) => number | null = () => null;
    document: ReturnType<MarkdagView['getDocument']>;
    readonly port: SearchPort;
    readonly view: MarkdagView;

    constructor(
        doc: Pick<ReturnType<typeof docOf>, 'parsed' | 'model'> | null,
        { folded = [], places = {} }: { folded?: number[]; places?: Record<number, Partial<ShownPlaces>> } = {},
    ) {
        this.document = doc && { parsed: doc.parsed, model: doc.model };
        this.folded = new Set(folded);
        const figure = this;
        this.port = {
            root: this.root as unknown as HTMLElement,
            area: () => this.root.getBoundingClientRect() as DOMRect,
            ownsKeys: () => this.ownsKeys,
            listen: (listener) => void (this.listener = listener),
            places: (id) => ({ details: 'popover', tags: 'node', ...places[id] }),
            elementOf: (id) => (this.isShown(id) ? ((this.nodes.get(id) ?? null) as unknown as HTMLElement | null) : null),
            popover: () => this.popover as unknown as ReturnType<SearchPort['popover']>,
            settledRect: () => null,
            frameOf: (group, member) => {
                const index = this.frameIndex(group, member);
                const none = { x: 0, y: 0, width: 0, height: 0 };
                return index === null ? null : { outline: none, label: none, element: new FakeElement('path') as unknown as SVGElement, index };
            },
            foldGap: () => this.foldGap,
            placeOverlays: () => this.onPlaceOverlays(),
            // 本物の図は、印が替わると重ね置きも置き直す
            setMarks: (marks) => {
                this.marks = marks;
                this.onPlaceOverlays();
            },
            travel: (change) => this.travel(change),
            announceFolds: () => void (this.announced += 1),
            dropOverlayLayer: () => void (this.droppedLayers += 1),
        };
        this.view = {
            getDocument: () => this.document,
            getFolded: () => [...figure.folded],
            getTransform: () => this.transform,
            setFolded: (ids: Iterable<number>) => this.refold([...ids]),
            nodeDirection: () => this.direction,
            attachOverlay: (element: FakeElement, options: (typeof figure.overlays)[number]['options']) => {
                const overlay = { element, options };
                this.overlays.push(overlay);
                this.root.append(element);
                return () => {
                    element.remove();
                    this.overlays.splice(this.overlays.indexOf(overlay), 1);
                };
            },
        } as unknown as MarkdagView;
        setSearchPort(this.view, this.port);
    }

    // 使う人かアプリが開閉を変えた
    refold(ids: readonly number[]): void {
        this.folded = new Set(ids);
        this.listener?.folded(false);
    }

    // 使う人が「i」の印を押して、吹き出しを開いた。開いていたものは入れ替わる
    pressMark(id: number): void {
        this.popover = { id, pinned: true, byUser: true, element: new FakeElement('DIV', 'mdag-popover') };
        this.listener?.repaint();
    }

    // 使う人が吹き出しを閉じた
    dismissPopover(): void {
        this.popover = null;
    }

    // 使う人かアプリが倍率を変えた
    zoomTo(k: number): void {
        this.transform = { ...this.transform, k };
        this.listener?.rescaled();
    }

    // 外から文書を差し替えた
    replace(doc: Pick<ReturnType<typeof docOf>, 'parsed' | 'model'>, kept: boolean): void {
        this.document = { parsed: doc.parsed, model: doc.model };
        this.listener?.redrawn({ kept, popover: null });
    }

    // 図を破棄した
    destroy(): void {
        this.listener?.destroyed();
        this.listener = null;
        setSearchPort(this.view, null);
    }

    private isShown(id: number): boolean {
        const parentOf = (child: number): number | null => this.document?.parsed.nodes[child - 1]?.parent ?? null;
        for (let parent = parentOf(id); parent !== null; parent = parentOf(parent)) if (this.folded.has(parent)) return false;
        return true;
    }

    private travel(change: Travel): boolean {
        this.travels.push(change);
        this.folded = new Set(change.folded);
        if (change.popover !== 'keep') this.popover = change.popover === null ? null : { id: change.popover, pinned: true, byUser: false, element: new FakeElement('DIV', 'mdag-popover') };
        return true;
    }
}
