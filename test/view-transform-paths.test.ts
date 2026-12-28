// 表示位置を変える道筋が、どれもパンとズームの部品 (PanZoom) の知らせから、外の層と図の層に書く 1 か所 (drawTransform) を通ることを確かめる。
// 2 つの形で見る: (a) 図の描画のソースを読み、2 つの層に書く所、それを呼ぶ所、表示位置を変えるメソッドの PanZoom の呼び方を調べる。
// (b) DOM の代わりに小さな偽物の要素を置いて図を作り、メソッドと見る人の操作 (ホイール、ドラッグ) を通して、書いた値と回数と順を見る。
// (b) では、LoD の付け外しが道筋で決まること (ズームの操作だけが使い始め、倍率が最後に変わってから 200ms で外す) も見る
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { layerTransforms, MarkdagView, type ViewHooks, type ViewTransform } from '../src/view/view';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const VIEW_FILE = join(SRC, 'view', 'view.ts');
const PAN_ZOOM_FILE = join(SRC, 'view', 'pan-zoom.ts');

// ---- (a) ソースを読む ----

// コメントを空白に替えたもの (code) と、さらに文字列とテンプレートの文字の部分も空白に替えたもの (masked)。位置と改行は元のまま。
// 括弧の対応と識別子の検索は masked で行い、文字列やコメントの中の括弧や語に惑わされないようにする (テンプレートの ${} の式は残す)。
// 引用符の文字列は行をまたがないので、正規表現の中の引用符で読み違えても、その行の終わりで戻る
function blankOut(source: string): { code: string; masked: string } {
    let code = '';
    let masked = '';
    const blank = (text: string): string => text.replace(/[^\n]/g, ' ');
    const keep = (text: string): void => {
        code += text;
        masked += text;
    };
    const hide = (text: string): void => {
        code += text;
        masked += blank(text);
    };
    const drop = (text: string): void => {
        code += blank(text);
        masked += blank(text);
    };
    // 開いているテンプレートの式 (${ ... }) ごとの、式の中の { の深さ
    const expressions: number[] = [];
    let index = 0;
    // テンプレートの文字の部分を、閉じる ` か式の始まり ${ まで読む
    const readTemplate = (): void => {
        while (index < source.length) {
            const char = source[index];
            if (char === '\\') {
                hide(source.slice(index, index + 2));
                index += 2;
            } else if (char === '`') {
                keep(char);
                index += 1;
                return;
            } else if (char === '$' && source[index + 1] === '{') {
                keep('${');
                index += 2;
                expressions.push(0);
                return;
            } else {
                hide(char ?? '');
                index += 1;
            }
        }
    };
    while (index < source.length) {
        const char = source[index] ?? '';
        const next = source[index + 1];
        if (char === '/' && next === '/') {
            const end = source.indexOf('\n', index);
            const stop = end < 0 ? source.length : end;
            drop(source.slice(index, stop));
            index = stop;
            continue;
        }
        if (char === '/' && next === '*') {
            const end = source.indexOf('*/', index + 2);
            const stop = end < 0 ? source.length : end + 2;
            drop(source.slice(index, stop));
            index = stop;
            continue;
        }
        if (char === "'" || char === '"') {
            keep(char);
            index += 1;
            while (index < source.length && source[index] !== char && source[index] !== '\n') {
                const step = source[index] === '\\' ? 2 : 1;
                hide(source.slice(index, index + step));
                index += step;
            }
            if (source[index] === char) {
                keep(char);
                index += 1;
            }
            continue;
        }
        if (char === '`') {
            keep(char);
            index += 1;
            readTemplate();
            continue;
        }
        const depth = expressions.at(-1);
        if (depth !== undefined && char === '{') expressions[expressions.length - 1] = depth + 1;
        if (depth !== undefined && char === '}') {
            if (depth === 0) {
                expressions.pop();
                keep(char);
                index += 1;
                readTemplate();
                continue;
            }
            expressions[expressions.length - 1] = depth - 1;
        }
        keep(char);
        index += 1;
    }
    return { code, masked };
}

// open の位置の括弧 (( か {) に対応する閉じ括弧の位置。同じ種類の括弧だけを数える
function closingOf(text: string, open: number): number {
    const opener = text[open];
    const closer = opener === '(' ? ')' : opener === '{' ? '}' : undefined;
    if (!closer) throw new Error(`${open} の位置は括弧ではない: ${opener}`);
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
        if (text[index] === opener) depth += 1;
        else if (text[index] === closer) {
            depth -= 1;
            if (depth === 0) return index;
        }
    }
    throw new Error(`${open} の位置の括弧が閉じていない`);
}

interface Span {
    start: number;
    end: number;
}
const within = (index: number, span: Span): boolean => index >= span.start && index <= span.end;

const source = readFileSync(VIEW_FILE, 'utf8');
const { code, masked } = blankOut(source);

// クラスのメンバー (4 つの空白で下げた定義) の、定義の始まりから本体の閉じ括弧まで。名前の定義がちょうど 1 つあることも確かめる。
// 本体の { は、引数の ) と同じ行の最後の { (戻り値の型に { } があっても読み違えない)
function memberSpan(name: string): Span {
    const pattern = new RegExp(String.raw`^ {4}(?:(?:private|protected|public|static|readonly|async|get|set)\s+)*${name}\s*\(`, 'gm');
    const found = [...masked.matchAll(pattern)];
    const match = found[0];
    if (found.length !== 1 || !match) throw new Error(`${name} の定義が ${found.length} 個ある`);
    const paramsClose = closingOf(masked, match.index + match[0].length - 1);
    const lineEnd = masked.indexOf('\n', paramsClose);
    const bodyOpen = masked.lastIndexOf('{', lineEnd);
    if (bodyOpen < paramsClose) throw new Error(`${name} の本体の { が引数と同じ行にない`);
    return { start: match.index, end: closingOf(masked, bodyOpen) };
}

const bodyOf = (name: string): string => {
    const span = memberSpan(name);
    return masked.slice(span.start, span.end + 1);
};

// PanZoom を作る式 (new PanZoom( ... ) の括弧の中)
function panZoomSpan(): Span {
    const found = [...masked.matchAll(/this\.panZoom = new PanZoom\(/g)];
    const match = found[0];
    if (found.length !== 1 || !match) throw new Error(`PanZoom を作る所が ${found.length} 個ある`);
    const open = match.index + match[0].length - 1;
    return { start: open, end: closingOf(masked, open) };
}

// name( を呼ぶ所の位置 (定義は除く)
function callsOf(name: string): number[] {
    const definition = memberSpan(name);
    const line = { start: definition.start, end: masked.indexOf('\n', definition.start) };
    return [...masked.matchAll(new RegExp(String.raw`\b${name}\s*\(`, 'g'))].map((match) => match.index).filter((index) => !within(index, line));
}

const LAYER_REF = /this\.(?:panLayer|canvas)(?![\w$])/g;

describe('表示位置を書く道筋 (ソースを読む)', () => {
    it('外の層と図の層の transform を書くのは drawTransform の中の 1 か所ずつだけで、ほかのメンバーは 2 つの層に触らない', () => {
        const constructor = memberSpan('constructor');
        const draw = memberSpan('drawTransform');
        const outside = [...masked.matchAll(LAYER_REF)].filter((match) => !within(match.index, constructor) && !within(match.index, draw));
        expect(outside.map((match) => `${match[0]} (${source.slice(0, match.index).split('\n').length} 行目)`)).toEqual([]);
        // コンストラクタは要素を作って並べるだけで、style には触らない
        expect(masked.slice(constructor.start, constructor.end + 1)).not.toMatch(/this\.(?:panLayer|canvas)\s*\.\s*(?:style|setAttribute|attributeStyleMap)\b/);
        const drawBody = bodyOf('drawTransform');
        expect(drawBody.match(/this\.panLayer\.style\.transform\s*=/g)).toHaveLength(1);
        expect(drawBody.match(/this\.canvas\.style\.transform\s*=/g)).toHaveLength(1);
        // 名前を文字列で引いて触る形 (this['canvas'] など) と、this から取り出して別の名前で持つ形もない
        expect(code).not.toMatch(/\[\s*(['"`])(?:panLayer|canvas)\1\s*\]/);
        expect(masked).not.toMatch(/\{[^{}]*\b(?:panLayer|canvas)\b[^{}]*\}\s*=\s*this\b/);
        const panLayerWords = [...masked.matchAll(/\bpanLayer\b/g)].filter((match) => !masked.slice(0, match.index).endsWith('this.'));
        expect(panLayerWords.map((match) => masked.slice(match.index - 20, match.index + 20).trim())).toEqual([expect.stringMatching(/private readonly panLayer:/)]);
    });

    it('drawTransform を呼ぶのは表示位置の知らせを受ける transformMoved だけで、transformMoved を呼ぶのは PanZoom に渡した受け口だけ。2 つの層を書いてから吹き出し、重ねた要素、onTransform に進む', () => {
        const draws = callsOf('drawTransform');
        expect(draws).toHaveLength(1);
        expect(within(draws[0] ?? -1, memberSpan('transformMoved'))).toBe(true);
        const hears = callsOf('transformMoved');
        expect(hears).toHaveLength(1);
        expect(within(hears[0] ?? -1, panZoomSpan())).toBe(true);
        const text = bodyOf('transformMoved');
        const order = ['drawTransform(', 'positionPopover(', 'placeOverlays(', 'onTransform'].map((word) => text.indexOf(word));
        expect(order.every((position) => position >= 0)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        // 入力の受け口を付ける相手は、図の領域 (viewport) の要素
        const { start } = panZoomSpan();
        expect(masked.slice(start, start + 40)).toMatch(/^\(\s*this\.viewport\s*,/);
    });

    it.each([
        ['setTransform', 'moveTo'],
        ['panBy', 'panBy'],
        ['zoomBy', 'zoomBy'],
        ['fit', 'moveTo'],
        ['focusNode', 'moveTo'],
        ['reshareScale', 'reapply'],
    ])('%s は PanZoom の %s を呼ぶだけで、層に直に書かない', (name, method) => {
        const body = bodyOf(name);
        expect(body.match(new RegExp(String.raw`this\.panZoom\.${method}\(`, 'g'))).toHaveLength(1);
        expect(body).not.toMatch(/\.style\b/);
        expect(body).not.toMatch(/drawTransform|transformMoved/);
        expect(body).not.toMatch(LAYER_REF);
    });

    it('ensureVisible は panBy を通してパンし、PanZoom と層に直に触らない', () => {
        const body = bodyOf('ensureVisible');
        expect(body).toMatch(/this\.panBy\(/);
        expect(body).not.toMatch(/this\.panZoom\b/);
        expect(body).not.toMatch(/\.style\b/);
        expect(body).not.toMatch(/drawTransform/);
        expect(body).not.toMatch(LAYER_REF);
    });

    it('図の描画が PanZoom を使うのは、作る、値を読む、上のメソッドから動かす、捨てる、だけ。PanZoom は値を持って知らせるだけで、要素の transform に書かない', () => {
        const movers = ['setTransform', 'panBy', 'zoomBy', 'fit', 'focusNode', 'reshareScale'].map(memberSpan);
        const strays = [...masked.matchAll(/this\.panZoom\b(?!\.transform\b)/g)].filter((match) => {
            const rest = masked.slice(match.index);
            if (/^this\.panZoom = new PanZoom\(/.test(rest)) return false;
            if (/^this\.panZoom\.destroy\(\)/.test(rest)) return !within(match.index, memberSpan('destroy'));
            return !(/^this\.panZoom\.(?:moveTo|panBy|zoomBy|reapply)\(/.test(rest) && movers.some((span) => within(match.index, span)));
        });
        expect(strays.map((match) => masked.slice(match.index - 40, match.index + 40).trim())).toEqual([]);
        const panZoom = blankOut(readFileSync(PAN_ZOOM_FILE, 'utf8')).code;
        expect(panZoom).not.toMatch(/\.transform\s*=(?!=)|setProperty\(\s*['"`]transform|\bpanLayer\b|\bcanvas\b/);
    });

    it('外の層と図の層のクラス名は、図の描画のコンストラクタで要素に付けるときにだけ出る (ほかのソースが層を探して書かない)', () => {
        const files = (dir: string): string[] =>
            readdirSync(dir)
                .flatMap((name) => {
                    const path = join(dir, name);
                    if (statSync(path).isDirectory()) return files(path);
                    return /\.(?:ts|js|mjs)$/.test(name) ? [path] : [];
                })
                .sort();
        const found = files(SRC).flatMap((file) =>
            [...blankOut(readFileSync(file, 'utf8')).code.matchAll(/mdag-(?:pan|canvas)(?![\w-])/g)].map((match) => ({ file: relative(ROOT, file).split(sep).join('/'), index: match.index, name: match[0] })),
        );
        expect(found.map(({ file, name }) => `${file}: ${name}`)).toEqual(['src/view/view.ts: mdag-pan', 'src/view/view.ts: mdag-canvas']);
        const constructor = memberSpan('constructor');
        for (const { index, name } of found) {
            expect(within(index, constructor), name).toBe(true);
            expect(code.slice(index - 40, index), name).toMatch(/this\.(?:panLayer|canvas)\.className = '$/);
        }
    });
});

// ---- (b) DOM の代わりの偽物の上で図を作る ----
// 図を作ることと、表示位置を変える道筋 (メソッドの呼び出し、ホイール、ドラッグ) が触る所だけを持つ。node の試験の環境には DOM がないため。
// style.transform への書き込みは、どの層に書いたかと、drawTransform の中だったかを記録する

interface TransformWrite {
    layer: string;
    value: string;
    insideDraw: boolean;
}
const writes: TransformWrite[] = [];
let drawDepth = 0;

interface FakeEventInit {
    button?: number;
    ctrlKey?: boolean;
    clientX?: number;
    clientY?: number;
    deltaY?: number;
    deltaMode?: number;
    view?: FakeWindow;
}

class FakeMouseEvent {
    currentTarget: unknown = null;
    target: unknown = null;
    stopped = false;
    defaultPrevented = false;
    button = 0;
    ctrlKey = false;
    clientX = 0;
    clientY = 0;
    deltaX = 0;
    deltaY = 0;
    deltaMode = 0;
    view: FakeWindow | null = null;
    constructor(
        readonly type: string,
        init: FakeEventInit = {},
    ) {
        Object.assign(this, init);
    }
    preventDefault(): void {
        this.defaultPrevented = true;
    }
    stopPropagation(): void {}
    stopImmediatePropagation(): void {
        this.stopped = true;
    }
}

type FakeListener = (this: unknown, event: FakeMouseEvent) => void;
type ListenOptions = boolean | { capture?: boolean; signal?: AbortSignal };
const captureOf = (options?: ListenOptions): boolean => (typeof options === 'boolean' ? options : options?.capture === true);

class FakeEventTarget {
    private entries: Array<{ type: string; listener: FakeListener; capture: boolean }> = [];

    addEventListener(type: string, listener: FakeListener | null, options?: ListenOptions): void {
        if (!listener) return;
        const capture = captureOf(options);
        if (this.entries.some((entry) => entry.type === type && entry.listener === listener && entry.capture === capture)) return;
        this.entries.push({ type, listener, capture });
        if (typeof options === 'object') options.signal?.addEventListener('abort', () => this.removeEventListener(type, listener, options));
    }

    removeEventListener(type: string, listener: FakeListener, options?: ListenOptions): void {
        const capture = captureOf(options);
        this.entries = this.entries.filter((entry) => !(entry.type === type && entry.listener === listener && entry.capture === capture));
    }

    // 足した順にリスナーを呼ぶ (捕捉と泡立ちの段は分けない)。stopImmediatePropagation で止める
    dispatch(event: FakeMouseEvent): void {
        event.currentTarget = this;
        event.target ??= this;
        for (const entry of this.entries.filter((item) => item.type === event.type)) {
            if (event.stopped) return;
            entry.listener.call(this, event);
        }
    }
}

class FakeNode extends FakeEventTarget {}

interface FakeStyle {
    transform: string;
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
    [key: string]: unknown;
}

function fakeStyle(owner: FakeElement): FakeStyle {
    let transform = '';
    const style = {
        setProperty(name: string, value: string): void {
            if (name === 'transform') style.transform = value;
            else style[name] = value;
        },
        removeProperty(name: string): void {
            delete style[name];
        },
    } as FakeStyle;
    Object.defineProperty(style, 'transform', {
        enumerable: true,
        get: () => transform,
        set: (value: string) => {
            transform = value;
            writes.push({ layer: owner.className, value, insideDraw: drawDepth > 0 });
        },
    });
    return style;
}

class FakeElement extends FakeNode {
    className = '';
    innerHTML = '';
    hidden = false;
    clientWidth = 800;
    clientHeight = 600;
    clientLeft = 0;
    clientTop = 0;
    offsetWidth = 0;
    offsetHeight = 0;
    parentElement: FakeElement | null = null;
    readonly children: FakeElement[] = [];
    readonly dataset: Record<string, string> = {};
    readonly style = fakeStyle(this);
    readonly classList = ((names: Set<string>) => ({
        add: (...items: string[]): void => items.forEach((item) => names.add(item)),
        remove: (...items: string[]): void => items.forEach((item) => names.delete(item)),
        toggle: (item: string, force?: boolean): boolean => {
            const on = force ?? !names.has(item);
            if (on) names.add(item);
            else names.delete(item);
            return on;
        },
        contains: (item: string): boolean => names.has(item),
    }))(new Set<string>());
    private readonly attributes = new Map<string, string>();

    constructor(readonly tagName: string) {
        super();
    }

    append(...nodes: FakeElement[]): void {
        for (const node of nodes) {
            node.parentElement = this;
            this.children.push(node);
        }
    }
    after(...nodes: FakeElement[]): void {
        this.parentElement?.append(...nodes);
    }
    setAttribute(name: string, value: string): void {
        this.attributes.set(name, String(value));
        if (name === 'class') this.className = String(value);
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
    toggleAttribute(name: string, force?: boolean): boolean {
        const on = force ?? !this.attributes.has(name);
        if (on) this.attributes.set(name, '');
        else this.attributes.delete(name);
        return on;
    }
    contains(other: unknown): boolean {
        for (let node = other instanceof FakeElement ? other : null; node; node = node.parentElement) if (node === this) return true;
        return false;
    }
    closest(): null {
        return null;
    }
    matches(): boolean {
        return false;
    }
    querySelector(): null {
        return null;
    }
    querySelectorAll(): FakeElement[] {
        return [];
    }
    getBoundingClientRect(): { x: number; y: number; left: number; top: number; right: number; bottom: number; width: number; height: number } {
        return { x: 0, y: 0, left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
    }
    scrollTo(): void {}
    // className の要素を子孫から探す (図が作った層を見つけるため)
    find(className: string): FakeElement {
        for (const child of this.children) {
            if (child.className === className) return child;
            try {
                return child.find(className);
            } catch {
                // この子の下にはない
            }
        }
        throw new Error(`.${className} がない`);
    }
}

class FakeSVGElement extends FakeElement {}

class FakeDocument extends FakeNode {
    readonly documentElement = new FakeElement('html');
    readonly body = new FakeElement('body');
    activeElement: FakeElement | null = null;
    createElement(tag: string): FakeElement {
        return new FakeElement(tag);
    }
    createElementNS(_namespace: string, tag: string): FakeElement {
        return new FakeSVGElement(tag);
    }
}

class FakeWindow extends FakeEventTarget {
    devicePixelRatio = 2;
    constructor(readonly document: FakeDocument) {
        super();
    }
    // 偽物の時計 (vi.useFakeTimers) が効くよう、呼ぶたびにその時の setTimeout を使う
    setTimeout(handler: () => void, delay?: number): unknown {
        return globalThis.setTimeout(handler, delay);
    }
    clearTimeout(id: unknown): void {
        globalThis.clearTimeout(id as Parameters<typeof globalThis.clearTimeout>[0]);
    }
}

class FakeResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
}

const fakeDocument = new FakeDocument();
const fakeWindow = new FakeWindow(fakeDocument);

// 図の private のメソッド drawTransform を包み、中にいる間に書いた transform を見分ける
interface DrawTransformHolder {
    drawTransform(transform: ViewTransform): void;
}
const drawHolder = MarkdagView.prototype as unknown as DrawTransformHolder;

// transform の文字列の中の数 (JS の数の文字列の形)
const numbersIn = (text: string): number[] => [...text.matchAll(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/g)].map((match) => Number(match[0]));

describe('偽物の DOM の上の図', () => {
    let drawSpy: MockInstance<(transform: ViewTransform) => void>;
    let view: MarkdagView;
    let root: FakeElement;
    let viewport: FakeElement;
    let pan: FakeElement;
    let canvas: FakeElement;
    let destroyed = false;
    // onTransform が呼ばれたときの値と、その時点の 2 つの層の transform
    let seen: Array<{ transform: ViewTransform; byUser: boolean; pan: string; canvas: string }> = [];

    beforeAll(() => {
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('document', fakeDocument);
        vi.stubGlobal('Node', FakeNode);
        vi.stubGlobal('Element', FakeElement);
        vi.stubGlobal('SVGElement', FakeSVGElement);
        vi.stubGlobal('MouseEvent', FakeMouseEvent);
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        vi.stubGlobal('requestAnimationFrame', () => 0);
        vi.stubGlobal('cancelAnimationFrame', () => undefined);
        const original = drawHolder.drawTransform;
        drawSpy = vi.spyOn(drawHolder, 'drawTransform').mockImplementation(function (this: unknown, transform: ViewTransform) {
            drawDepth += 1;
            try {
                original.call(this, transform);
            } finally {
                drawDepth -= 1;
            }
        });
    });

    afterAll(() => {
        drawSpy.mockRestore();
        vi.unstubAllGlobals();
    });

    beforeEach(() => {
        vi.useFakeTimers();
        fakeWindow.devicePixelRatio = 2;
        root = new FakeElement('div');
        seen = [];
        const hooks: ViewHooks = {
            onTransform: (transform, byUser) => seen.push({ transform: { ...transform }, byUser, pan: pan.style.transform, canvas: canvas.style.transform }),
        };
        view = new MarkdagView(root as unknown as HTMLElement, hooks);
        destroyed = false;
        viewport = root.find('mdag-viewport');
        pan = root.find('mdag-pan');
        canvas = root.find('mdag-canvas');
    });

    afterEach(() => {
        if (!destroyed) view.destroy();
        vi.useRealTimers();
    });

    const POINT = { x: 400, y: 300 };

    function wheel(deltaY: number, at = POINT): void {
        viewport.dispatch(new FakeMouseEvent('wheel', { deltaY, clientX: at.x, clientY: at.y, view: fakeWindow }));
    }

    function drag(from: { x: number; y: number }, moves: Array<{ x: number; y: number }>): void {
        viewport.dispatch(new FakeMouseEvent('mousedown', { button: 0, clientX: from.x, clientY: from.y, view: fakeWindow }));
        for (const point of moves) fakeWindow.dispatch(new FakeMouseEvent('mousemove', { button: 0, clientX: point.x, clientY: point.y, view: fakeWindow }));
        const last = moves.at(-1) ?? from;
        fakeWindow.dispatch(new FakeMouseEvent('mouseup', { button: 0, clientX: last.x, clientY: last.y, view: fakeWindow }));
    }

    // 1 つの道筋を回し、zoom のハンドラからの書き込みを確かめる。count はハンドラが呼ばれる回数 (メソッドは 1 回、ホイールはイベントごと、ドラッグは移動ごと)
    function expectDrawnThroughOnePlace(run: () => void, count: number, byUser: boolean): void {
        writes.length = 0;
        drawSpy.mockClear();
        seen = [];
        run();
        const ratio = fakeWindow.devicePixelRatio;
        expect(seen).toHaveLength(count);
        // ハンドラが呼ばれるたびに 1 回 drawTransform を通り、渡す値はハンドラが外へ知らせる値と同じ
        expect(drawSpy).toHaveBeenCalledTimes(count);
        expect(drawSpy.mock.contexts.every((context) => context === view)).toBe(true);
        expect(drawSpy.mock.calls.map(([transform]) => transform)).toEqual(seen.map((item) => item.transform));
        for (const item of seen) {
            expect(item.byUser).toBe(byUser);
            // 外へ知らせる前に、2 つの層をその値で書き終えている
            expect({ pan: item.pan, canvas: item.canvas }).toEqual(layerTransforms(item.transform, ratio));
            // 書いた 2 段を合わせると、移動は Math.fround(元の移動)、倍率は元の倍率。外の移動は画面の画素の格子に乗る。
            // ブラウザは translate の px を 32 ビットの浮動小数で持つので、どちらの値もその形で見る (書いた数がそのまま 32 ビットで表せ、
            // 32 ビットで足しても Math.fround(元の移動)。外の移動は 1 / ratio の刻みの点を 32 ビットにした値)
            const [panX = Number.NaN, panY = Number.NaN] = numbersIn(item.pan);
            const [restX = Number.NaN, restY = Number.NaN, k = Number.NaN] = numbersIn(item.canvas);
            for (const value of [panX, panY, restX, restY]) expect(Math.fround(value)).toBe(value);
            expect(panX + restX).toBe(Math.fround(item.transform.x));
            expect(panY + restY).toBe(Math.fround(item.transform.y));
            expect(Math.fround(panX + restX)).toBe(Math.fround(item.transform.x));
            expect(Math.fround(panY + restY)).toBe(Math.fround(item.transform.y));
            expect(k).toBe(item.transform.k);
            expect(Math.fround(Math.round(panX * ratio) / ratio)).toBe(panX);
            expect(Math.fround(Math.round(panY * ratio) / ratio)).toBe(panY);
        }
        // 2 つの層への書き込みは、どれも drawTransform の中で、ハンドラ 1 回につき 1 回ずつ
        const layerWrites = writes.filter((write) => write.layer === 'mdag-pan' || write.layer === 'mdag-canvas');
        expect(layerWrites.filter((write) => write.layer === 'mdag-pan')).toHaveLength(count);
        expect(layerWrites.filter((write) => write.layer === 'mdag-canvas')).toHaveLength(count);
        expect(layerWrites.filter((write) => !write.insideDraw)).toEqual([]);
        // 層に残る値は、今の表示位置 (getTransform) を分けたもの
        expect({ pan: pan.style.transform, canvas: canvas.style.transform }).toEqual(layerTransforms(view.getTransform(), ratio));
    }

    describe('表示位置を書く道筋 (偽物の DOM)', () => {
        it('図を作っただけでは、どちらの層にも書かない', () => {
            expect(pan.style.transform).toBe('');
            expect(canvas.style.transform).toBe('');
            expect(viewport.children).toEqual([pan]);
            expect(pan.children).toEqual([canvas]);
        });

        it('setTransform は zoom のハンドラから 1 回書く (見る人の操作ではない)', () => {
            expectDrawnThroughOnePlace(() => view.setTransform({ x: 37.5, y: -12.25, k: 1.6 }), 1, false);
            expect(view.getTransform()).toEqual({ x: 37.5, y: -12.25, k: 1.6 });
        });

        it('setTransform に数値として使えない指定を渡すと、どちらの層にも書かない', () => {
            view.setTransform({ x: 10.3, y: 4.4, k: 0.5 });
            expectDrawnThroughOnePlace(() => view.setTransform({ x: Number.NaN, y: 0, k: 1 }), 0, false);
            expectDrawnThroughOnePlace(() => view.setTransform({ x: 0, y: 0, k: 0 }), 0, false);
        });

        it('panBy は zoom のハンドラから 1 回書く', () => {
            view.setTransform({ x: 100, y: 50, k: 0.5 });
            expectDrawnThroughOnePlace(() => view.panBy(10.3, -4.7), 1, false);
            const { x, y, k } = view.getTransform();
            expect(x).toBeCloseTo(110.3, 9);
            expect(y).toBeCloseTo(45.3, 9);
            expect(k).toBe(0.5);
        });

        it('zoomBy は zoom のハンドラから 1 回書く', () => {
            view.setTransform({ x: 100, y: 50, k: 1 });
            expectDrawnThroughOnePlace(() => view.zoomBy(0.8, { x: 210, y: 130 }), 1, false);
            expect(view.getTransform().k).toBeCloseTo(0.8, 12);
        });

        it('ホイールは、イベントごとに zoom のハンドラから書く (見る人の操作)', () => {
            expectDrawnThroughOnePlace(
                () => {
                    wheel(120);
                    wheel(-37);
                },
                2,
                true,
            );
        });

        it('ドラッグは、移動ごとに zoom のハンドラから書き、押下と離したときには書かない (見る人の操作)', () => {
            view.setTransform({ x: 0.3, y: 0.7, k: 0.15 });
            expectDrawnThroughOnePlace(() => drag({ x: 300, y: 200 }, [{ x: 305.5, y: 203.25 }, { x: 320.1, y: 190 }, { x: 399, y: 117.7 }]), 3, true);
            expect(view.getTransform().k).toBe(0.15);
        });

        it('画面の画素の大きさが変わっても、次に表示位置を書くまで層は置き直さず、次に書くときに新しい格子に乗る', () => {
            view.setTransform({ x: 10.3, y: -4.6, k: 1 });
            const before = { pan: pan.style.transform, canvas: canvas.style.transform };
            writes.length = 0;
            fakeWindow.devicePixelRatio = 3;
            expect(writes).toEqual([]);
            expect({ pan: pan.style.transform, canvas: canvas.style.transform }).toEqual(before);
            expectDrawnThroughOnePlace(() => view.panBy(0, 0), 1, false);
            // 10.3 に近い 1/3 の刻みは 31/3、-4.6 に近いのは -14/3 (どちらも 32 ビットにした値)
            const [panX = Number.NaN, panY = Number.NaN] = numbersIn(pan.style.transform);
            expect(panX).toBe(Math.fround(31 / 3));
            expect(panY).toBe(Math.fround(-14 / 3));
        });
    });

    describe('LoD の付け外しの道筋 (偽物の DOM、画面の画素の大きさ 2)', () => {
        const lod = (): boolean => root.hasAttribute('data-lod');
        // 詳細の文字 (13px) が画面の画素の大きさ 2 で height 画素に描かれる倍率
        const scaleFor = (height: number): number => height / 26;
        const zoomTo = (k: number): void => view.zoomBy(k / view.getTransform().k, POINT);

        it('zoomBy で文字の高さが 8 以下になると使い始め、倍率が最後に変わってから 200ms で外す', () => {
            zoomTo(scaleFor(7.8));
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(199);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
        });

        it('zoomBy を続けると、倍率が変わるたびに待ちを掛け直す', () => {
            zoomTo(scaleFor(7.8));
            vi.advanceTimersByTime(150);
            zoomTo(scaleFor(7));
            vi.advanceTimersByTime(199);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
        });

        it('倍率の変わらない zoomBy (下限の 0.05 でさらに引く) は、待ちを掛け直さない', () => {
            view.zoomBy(0.01, POINT);
            expect(view.getTransform().k).toBe(0.05);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(150);
            view.zoomBy(0.5, POINT);
            expect(view.getTransform().k).toBe(0.05);
            vi.advanceTimersByTime(49);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
        });

        it('setTransform で文字の高さが 8 以下の倍率に移っても、使い始めない (1 回で移るものはズームの操作ではない)', () => {
            view.setTransform({ x: 12, y: 34, k: scaleFor(4) });
            expect(lod()).toBe(false);
            vi.advanceTimersByTime(300);
            expect(lod()).toBe(false);
            // その倍率からのズームの操作では使い始める
            zoomTo(scaleFor(3.8));
            expect(lod()).toBe(true);
        });

        it('ホイールのズームで使い始め、最後のホイールから 200ms で外す (パンとズームが操作の終わりとする 150ms では外さない)', () => {
            view.setTransform({ x: 0, y: 0, k: 0.5 });
            wheel(500);
            expect(view.getTransform().k).toBeCloseTo(0.25, 12);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(100);
            wheel(100);
            vi.advanceTimersByTime(150);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(49);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
        });

        it('ドラッグと panBy では使い始めず、使っている間に動かしても待ちを掛け直さない', () => {
            view.setTransform({ x: 0, y: 0, k: scaleFor(4) });
            drag({ x: 300, y: 200 }, [{ x: 340, y: 230 }]);
            view.panBy(30, 0);
            expect(lod()).toBe(false);
            zoomTo(scaleFor(3.8));
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(100);
            drag({ x: 300, y: 200 }, [{ x: 310, y: 205 }, { x: 330, y: 220 }]);
            view.panBy(10, 10);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(99);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
        });

        it('使っている間は文字の高さが 9 を超えるまで外さず、使っていないときは 8 を超える間は使い始めない (寄せと引きのずらし)', () => {
            zoomTo(scaleFor(8.5));
            expect(lod()).toBe(false);
            zoomTo(scaleFor(7));
            expect(lod()).toBe(true);
            zoomTo(scaleFor(8.5));
            expect(lod()).toBe(true);
            zoomTo(scaleFor(8.95));
            expect(lod()).toBe(true);
            // 9 を超えたら、待ちを待たずにすぐ外す
            zoomTo(scaleFor(9.5));
            expect(lod()).toBe(false);
            zoomTo(scaleFor(8.5));
            expect(lod()).toBe(false);
        });

        it('使っている間の setTransform: 文字の高さが 9 以下なら付けたまま待ちを掛け直さず、9 を超えればすぐ外す', () => {
            zoomTo(scaleFor(7));
            vi.advanceTimersByTime(100);
            view.setTransform({ x: 5, y: 5, k: scaleFor(8.5) });
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(99);
            expect(lod()).toBe(true);
            vi.advanceTimersByTime(1);
            expect(lod()).toBe(false);
            zoomTo(scaleFor(7));
            expect(lod()).toBe(true);
            view.setTransform({ x: 5, y: 5, k: scaleFor(9.5) });
            expect(lod()).toBe(false);
        });

        it('切り替えの倍率は画面の画素の大きさで変わり、決めるたびにその時の大きさを読む', () => {
            // 倍率 0.5 の文字の高さは、画面 2 で 13 (使わない)、画面 1 で 6.5 (使う)
            zoomTo(0.5);
            expect(lod()).toBe(false);
            fakeWindow.devicePixelRatio = 1;
            zoomTo(0.49);
            expect(lod()).toBe(true);
        });

        it('使っている間に図を片付けると外し、待ちが切れても付け直さない', () => {
            zoomTo(scaleFor(5));
            expect(lod()).toBe(true);
            view.destroy();
            destroyed = true;
            expect(lod()).toBe(false);
            vi.advanceTimersByTime(500);
            expect(lod()).toBe(false);
        });
    });
});
