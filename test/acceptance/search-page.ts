// 図の中の検索の受け入れの例のうち、図を開いたページの中でしかできないことを受け持つ部品。
// 例の作り方のとおりに図を描き、例の書き方の押す相手を画面の押せる点にし、段のあとに見えるものを読む。
// 読むのは、画面に出ているもの (要素、色、四角) と、公開の API の値だけ。検索の中の状態は読まない。
// 期待と照らすのは、例の読み方の部品の側。ここの返す値は、ページの外へ渡せるものだけにする。
// 図を作る入口は呼ぶ側が渡す (開発中のソースか、ビルドした配布物か)。
import type { attachSearch, buildModel, MarkdagView, parseDocument, render } from '../../src/index';
import type { MarkdagEditor, mountEditor } from '../../src/editor';
import type { MountPlan } from './search-examples';

export interface MarkdagEntries {
    render: typeof render;
    MarkdagView: typeof MarkdagView;
    parseDocument: typeof parseDocument;
    buildModel: typeof buildModel;
    attachSearch: typeof attachSearch;
    mountEditor: typeof mountEditor;
}

export interface StageElements {
    // 図の要素。2 つ目は、図を 2 つ並べる例だけが使う
    figures: HTMLElement[];
    // 図の外の入力欄と、フォーカスを受けない空き
    input: HTMLElement;
    blank: HTMLElement;
}

export interface FigureView {
    x: number;
    y: number;
    k: number;
}

export interface FoldNotice {
    by_user: boolean;
    folded: string[];
}

export interface RowSeen {
    badges: string[];
    path: string;
    excerpt: string;
    excerptLines: number;
    places: string;
    // 行に出ている名前の文字。切った所の「…」を含む
    name: string;
    // 名前の中で一致の色の付いた文字
    colored: string[];
    // その文字の全部が、名前の欄の端で切れずに見えているか
    coloredInView: boolean;
}

// コンテキストメニュー
export interface MenuSeen {
    // 選んだノードの箱の上か下か
    side: 'above' | 'below' | 'over';
    leftOfBar: boolean;
    // 図の外にあるか、ほかのものに隠れているボタンの名前
    covered: string[];
}

export interface PartSeen {
    part: string;
    text: string;
    // 図の要素の左上からの x、y、幅、高さ
    rect: number[];
    look: Record<string, string>;
}

// 図 1 つから読んだ全部。ノードは名前、枠は「枠:名前」
export interface Seen {
    bar: 'open' | 'closed';
    text: string | null;
    textSelected: boolean;
    count: string;
    current: string;
    // 今の一致の色の印が付いているノードと枠
    marks: string[];
    rows: string[];
    rowDetails: Record<string, RowSeen>;
    currentRowVisible: boolean;
    checkboxes: Record<string, boolean>;
    barParts: string[];
    barCorner: string | null;
    barCovers: string[];
    checkboxesBelowInput: boolean;
    listBelowInput: boolean;
    drawn: string[];
    faded: string[];
    lines: { all: number; faded: number };
    colored: Record<string, string[]>;
    popoverColored: string[];
    insides: Record<string, string>;
    // 丸い札の枝
    insideDots: string[];
    // 札が重なっている、ノードの名前かつまみ
    insideCovers: string[];
    // 枝の箱と札の間 (px)
    insideGaps: Record<string, number>;
    infoColored: string[];
    folded: string[];
    popover: string;
    // 描かれているものごとに、全体が図の中にあって、検索バーと左のツールバーに隠れていないか
    inView: Record<string, boolean>;
    places: Record<string, [number, number]>;
    popoverInView: boolean;
    matchInView: boolean;
    // ノードの名前の文字の、画面の大きさ (px)
    textSize: number;
    transform: FigureView;
    closedDuring: string[];
    // 段の間に、1 コマでも全体が見えたノードと枠
    seenDuring: string[];
    // 段の最後の操作のあと、段の始まりとも終わりとも違う所にノードがあったコマの数
    midwayFrames: number;
    foldNotices: FoldNotice[];
    focus: string;
    leftToBrowser: boolean | null;
    source: string;
    changes: number;
    diagnostics: Array<{ code: string; severity: string }>;
    mode: string;
    selection: string;
    input: string;
    inputValue: string | null;
    tool: string;
    // 開いているパネル
    panel: string;
    menu: MenuSeen | null;
    drawing: PartSeen[];
}

export interface Spot {
    x: number;
    y: number;
}

export interface SearchStage {
    mount(plan: MountPlan): Promise<void>;
    // 単体 HTML の頁に置いたとき、描かれている図を読む相手にする
    adopt(plan: MountPlan): Promise<void>;
    settle(): Promise<void>;
    // 図が動いている途中になるまで待つ
    moving(): Promise<void>;
    beginStep(): void;
    pointOf(target: Record<string, unknown>, figure: number): Spot;
    place(value: { node: string; at: [number, number]; zoom?: number }, figure: number): void;
    update(text: string, figure: number): void;
    callApi(name: string, figure: number): void;
    read(figure: number): Seen;
    // フォーカスのある欄の文字を全部選ぶ
    selectField(): void;
}

interface Figure {
    root: HTMLElement;
    view: MarkdagView;
    editor: MarkdagEditor | null;
    source(): string;
    diagnostics(): ReadonlyArray<{ code: string; severity: string }>;
    update: ((text: string) => void) | null;
    destroy(): void;
    changes: number;
    notices: FoldNotice[];
    // 段の始まりから見て、1 コマでも閉じていた枝
    closed: Set<string>;
    // 段の始まりから見て、1 コマでも全体が見えたもの
    viewed: Set<string>;
    // 段の始まりからの、コマごとのノードの箱の左、上、幅
    frames: BoxPlaces[];
    // 最後にキーかマウスのボタンが押されたときの、コマの番号
    pressedAt: number;
}

type BoxPlaces = ReadonlyMap<string, readonly [number, number, number]>;

const FADED_BELOW = 0.9;
const SETTLED_FRAMES = 3;
const LONGEST_WAIT = 400;
// 動き始めるのを待つコマの数
const STARTING_FRAMES = 10;
const ROUND = 1;
const MOVED = 1;
const MODIFIERS: readonly string[] = ['Shift', 'Control', 'Alt', 'Meta'];
// 暗いテーマの「i」の印の、一致の色 (濃い地の上で見分けられるように、文字に付ける色より明るい)
const DARK_MARK = 'rgb(242, 183, 5)';
const TOUCHING = 0.5;
const ALIGNED = 1.5;
const BUTTONS: Record<string, string> = { 前へ: '前の一致へ', 次へ: '次の一致へ', 閉じる: '検索を閉じる' };
const TOOLS: Record<string, string> = { details: '詳細表示' };
const CHECKBOXES = ['詳細も探す', '畳まれているノードも探す'];

const nfc = (text: string): string => text.normalize('NFC');
const round = (value: number): number => Math.round(value * 100) / 100;
const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()));
const isShown = (element: Element | null | undefined): element is Element =>
    element != null && element.isConnected && element.getClientRects().length > 0 && element.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true } as CheckVisibilityOptions);
const shownIn = (root: ParentNode, selector: string): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(selector)].filter(isShown);
const within = (inner: DOMRect, outer: DOMRect): boolean =>
    inner.left >= outer.left - TOUCHING && inner.right <= outer.right + TOUCHING && inner.top >= outer.top - TOUCHING && inner.bottom <= outer.bottom + TOUCHING;
const overlap = (a: DOMRect, b: DOMRect): DOMRect | null => {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const width = Math.min(a.right, b.right) - left;
    const height = Math.min(a.bottom, b.bottom) - top;
    return width > TOUCHING && height > TOUCHING ? new DOMRect(left, top, width, height) : null;
};
const opacityOf = (element: Element, root: Element): number => {
    let opacity = 1;
    for (let at: Element | null = element; at && at !== root; at = at.parentElement) opacity *= Number(getComputedStyle(at).opacity);
    return opacity;
};

// CSS の変数の色を、計算したあとの書き方にする
function colorOf(root: Element, variable: string): string {
    const probe = document.createElement('i');
    probe.style.color = getComputedStyle(root).getPropertyValue(variable);
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
}

// ---- 文字の色 ----

const blockOf = (node: Node): Element | null => {
    let at = node instanceof Element ? node : node.parentElement;
    while (at && getComputedStyle(at).display.startsWith('inline')) at = at.parentElement;
    return at;
};

// 登録された範囲は画面の四角を持たないことがあるので (StaticRange)、同じ端の範囲を作り直して測る
function rangesIn(scope: Element): Range[] {
    const all = ['mdag-search', 'mdag-search-current'].flatMap((name) => [...((CSS.highlights?.get(name) ?? new Set()) as unknown as Set<AbstractRange>)]);
    return all
        .filter(({ startContainer }) => scope.contains(startContainer) && isShown(startContainer.parentElement))
        .map(({ startContainer, startOffset, endContainer, endOffset }) => {
            const range = document.createRange();
            range.setStart(startContainer, startOffset);
            range.setEnd(endContainer, endOffset);
            return range;
        })
        .filter((range) => range.getClientRects().length > 0)
        .sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
}

// 色の付いた文字を、上から順に。続けて付いている所は 1 つにまとめる (太字の境目で範囲が分かれていても、見た目は 1 つ)
function coloredTexts(scope: Element): string[] {
    const texts: string[] = [];
    let last: Range | null = null;
    for (const range of rangesIn(scope)) {
        const gap = last ? document.createRange() : null;
        if (gap && last) {
            gap.setStart(last.endContainer, last.endOffset);
            gap.setEnd(range.startContainer, range.startOffset);
        }
        if (gap && last && gap.toString() === '' && blockOf(last.endContainer) === blockOf(range.startContainer)) texts.push((texts.pop() ?? '') + range.toString());
        else texts.push(range.toString());
        last = range;
    }
    return texts.map(nfc);
}

// ---- 画面に出る文字 ----

const pseudoText = (element: Element, which: '::before' | '::after'): string => /^"(.*)"$/.exec(getComputedStyle(element, which).content)?.[1] ?? '';

// 文字の大きさが 0 のもの、見えない大きさに畳んだもの、要素の前後に足した文字も、画面のとおりに読む
function shownText(element: Element): string {
    const { width, height } = element.getBoundingClientRect();
    if (!isShown(element) || width <= 1 || height <= 1) return '';
    const isDrawn = Number.parseFloat(getComputedStyle(element).fontSize) > 0;
    const own = [...element.childNodes].map((child) => (child instanceof Element ? shownText(child) : child instanceof Text && isDrawn ? child.data : ''));
    return nfc([pseudoText(element, '::before'), ...own, pseudoText(element, '::after')].join(''));
}

// ノードの名前の文字の四角。タグ、中に開いた詳細、「i」の印は含まない
function nameRects(content: Element | null): DOMRect[] {
    if (!content) return [];
    const texts = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const rects: DOMRect[] = [];
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        if (!text.nodeValue?.trim() || text.parentElement?.closest('.mdag-tags, .mdag-details, .mdag-note-mark')) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        rects.push(...range.getClientRects());
    }
    return rects;
}

// ---- 図の中の相手 ----

const nodesOf = ({ view }: Figure) => view.getDocument()?.parsed.nodes ?? [];
const nameOf = (figure: Figure, id: number): string => nfc(nodesOf(figure).find((node) => node.id === id)?.refText ?? `id ${id}`);
function idOf(figure: Figure, name: unknown): number {
    const found = nodesOf(figure).filter((node) => nfc(node.refText) === nfc(String(name)));
    if (found.length !== 1 || !found[0]) throw new Error(`ノード「${String(name)}」が ${found.length} 個ある`);
    return found[0].id;
}
const drawnNodes = ({ root }: Figure): HTMLElement[] => shownIn(root, '.mdag-node[data-id]').filter((node) => isShown(node.querySelector('.mdag-box')));
const boxOf = (node: Element): Element => node.querySelector('.mdag-box') ?? node;
const nodeName = (figure: Figure, node: HTMLElement): string => nameOf(figure, Number(node.dataset.id));

// 枠の図形ごとの、名前の文字。名前は、次の枠までの間に描かれている
const framesOf = ({ root }: Figure): Array<{ outline: Element; label: Element | null; name: string }> =>
    [...root.querySelectorAll('.mdag-frame')].map((outline) => {
        let label: Element | null = null;
        for (let next = outline.nextElementSibling; next && !next.matches('.mdag-frame'); next = next.nextElementSibling) if (next.matches('.mdag-frame-label')) label = next;
        return { outline, label, name: `枠:${nfc(label?.textContent ?? '')}` };
    });

const barOf = ({ root }: Figure): HTMLElement | null => shownIn(root, '.mdag-search')[0] ?? null;
// 「グループ」の印は枠の行にも、右に出るグループの名前に一致したノードの行にも付くので、行の名前が枠を出すグループの名前なら枠の行とする。
// 長い名前は「…」で切って出るので、残った文字を名前の中に持つノードが 1 つだけなら、そのノードの名前で呼ぶ
const rowName = (figure: Figure, row: Element): string => {
    const name = nfc(row.querySelector('.mdag-search-name')?.textContent ?? '');
    const marked = [...row.querySelectorAll('.mdag-search-mark')].some((mark) => mark.textContent === 'グループ');
    const framed = figure.view.getDocument()?.model.groups.some(({ label, boundary }) => boundary && nfc(label.replace(/[ \t\n\r]+/g, ' ').trim()) === name);
    if (marked && framed) return `枠:${name}`;
    const left = name.replace(/^…|…$/g, '');
    const [found, ...others] = left === name ? [] : nodesOf(figure).filter((node) => nfc(node.refText).includes(left));
    return found && others.length === 0 ? nfc(found.refText) : name;
};
const checkboxOf = (bar: Element, label: string): HTMLInputElement | null => [...bar.querySelectorAll('label')].find((item) => item.textContent?.trim() === label)?.querySelector('input') ?? null;
const buttonOf = (bar: Element, name: string): HTMLElement | null => bar.querySelector(`button[aria-label="${BUTTONS[name] ?? name}"]`);

interface InsideLabel {
    label: HTMLElement;
    // 札の付いた枝
    name: string;
    gap: number;
}

// 札は枝の箱の外の、線の出る側 (左から右の範囲は右、上から下の範囲は下) に、箱と中心を揃えて重ねて置かれる。揃っている箱のうち、いちばん近いものの札とする
function insidesOf(figure: Figure): InsideLabel[] {
    const boxes = drawnNodes(figure).map((node) => ({ name: nodeName(figure, node), rect: boxOf(node).getBoundingClientRect() }));
    return shownIn(figure.root, '.mdag-search-inside').map((label, index) => {
        const rect = label.getBoundingClientRect();
        const gaps = boxes.flatMap(({ name, rect: box }) => [
            ...(Math.abs(rect.top + rect.height / 2 - box.top - box.height / 2) <= ALIGNED && rect.left >= box.right ? [{ name, gap: rect.left - box.right }] : []),
            ...(Math.abs(rect.left + rect.width / 2 - box.left - box.width / 2) <= ALIGNED && rect.top >= box.bottom ? [{ name, gap: rect.top - box.bottom }] : []),
        ]);
        const [nearest] = gaps.sort((a, b) => a.gap - b.gap);
        return { label, name: nearest?.name ?? `相手の分からない札 ${index + 1}`, gap: nearest?.gap ?? 0 };
    });
}

function isRound(element: Element): boolean {
    const { width, height } = element.getBoundingClientRect();
    const radius = getComputedStyle(element).borderTopLeftRadius;
    const size = Number.parseFloat(radius) * (radius.includes('%') ? width / 100 : 1);
    return Math.abs(width - height) <= ROUND && size >= Math.min(width, height) / 2 - ROUND;
}

// 札が重なっている、ノードの名前と、選んだノードのつまみ
function coveredByInsides(figure: Figure, insides: readonly InsideLabel[]): string[] {
    const { root } = figure;
    const others = [
        ...drawnNodes(figure).map((node) => ({ what: `「${nodeName(figure, node)}」の名前`, rects: nameRects(node.querySelector('.mdag-content')) })),
        ...shownIn(root, '.mdag-editor-handle').map((handle) => ({ what: handle.dataset.handle === 'link' ? '線を引く点' : '「+」のつまみ', rects: [handle.getBoundingClientRect()] })),
    ];
    return insides.flatMap(({ label, name }) => {
        const own = label.getBoundingClientRect();
        return others.filter(({ rects }) => rects.some((rect) => overlap(own, rect) !== null)).map(({ what }) => `「${name}」の所の印が、${what}に重なっている`);
    });
}

const foldedNames = (figure: Figure): string[] => figure.view.getFolded().map((id) => nameOf(figure, id));

// 要素の中で、表に出ている点。真ん中に近い所から探す
function spotIn(element: Element, avoid: string | null = null): Spot | null {
    const rect = element.getBoundingClientRect();
    const [middleX, middleY] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const step = Math.max(1, Math.min(rect.width, rect.height) / 8);
    const spots: Spot[] = [{ x: middleX, y: middleY }];
    for (let y = rect.top + step / 2; y < rect.bottom; y += step) for (let x = rect.left + step / 2; x < rect.right; x += step) spots.push({ x, y });
    spots.sort((a, b) => Math.hypot(a.x - middleX, a.y - middleY) - Math.hypot(b.x - middleX, b.y - middleY));
    return (
        spots.find(({ x, y }) => {
            if (x < 1 || y < 1 || x > innerWidth - 1 || y > innerHeight - 1) return false;
            const hit = document.elementFromPoint(x, y);
            return hit !== null && element.contains(hit) && !(avoid && hit.closest(avoid));
        }) ?? null
    );
}

// 図の中の、何もない所。左下の隅に近い所から探す
function emptySpot({ root }: Figure): Spot | null {
    const ground = root.querySelector(':scope > .mdag-viewport');
    const rect = root.getBoundingClientRect();
    const isEmpty = (x: number, y: number): boolean => document.elementFromPoint(x, y) === ground;
    for (let away = 24; away < rect.width + rect.height; away += 12) {
        for (let along = 0; along <= away; along += 12) {
            const [x, y] = [rect.left + along + 12, rect.bottom - (away - along) - 12];
            if (x > rect.right - 12 || y < rect.top + 12) continue;
            // 端の点は、隣の部品の当たりに入ることがある
            if ([[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]].every(([dx = 0, dy = 0]) => isEmpty(x + dx, y + dy))) return { x, y };
        }
    }
    return null;
}

// ---- 見えるもの ----

function focusOf(figure: Figure, elements: StageElements | null): string {
    const active = document.activeElement;
    const { root } = figure;
    if (active === null || active === document.body) return 'none';
    if (active === elements?.input) return 'outside';
    if (active === root) return 'diagram';
    if (!root.contains(active)) return 'elsewhere';
    if (active.matches('.mdag-search-input')) return 'search';
    if (active.matches('.mdag-editor-name-input')) return 'name';
    if (active.closest('.mdag-editor-details-editor')) return 'details';
    return `diagram:${active.className || active.tagName.toLowerCase()}`;
}

function selectionOf(figure: Figure): string {
    const selection = figure.editor?.getSelection();
    if (!selection || selection.kind === 'none') return 'none';
    if (selection.kind === 'nodes') return `nodes:${selection.nodes.map(({ id }) => nameOf(figure, id)).join(',')}`;
    return selection.kind === 'group' ? `group:${selection.id}` : JSON.stringify(selection);
}

// 選んだノードの箱の全部と比べた、コンテキストメニューの所
function menuOf(figure: Figure): MenuSeen | null {
    const { root, editor } = figure;
    const menu = shownIn(root, '.mdag-editor-bar')[0];
    if (!menu) return null;
    const rect = menu.getBoundingClientRect();
    const area = root.getBoundingClientRect();
    const selection = editor?.getSelection();
    const chosen = selection?.kind === 'nodes' ? selection.nodes.map(({ id }) => id) : [];
    const boxes = drawnNodes(figure).filter((node) => chosen.includes(Number(node.dataset.id))).map((node) => boxOf(node).getBoundingClientRect());
    const isPressable = (button: Element): boolean => {
        const own = button.getBoundingClientRect();
        const hit = document.elementFromPoint(own.left + own.width / 2, own.top + own.height / 2);
        return within(own, area) && hit !== null && button.contains(hit);
    };
    const bar = barOf(figure)?.getBoundingClientRect();
    return {
        side: boxes.length === 0 ? 'over' : rect.bottom <= Math.min(...boxes.map(({ top }) => top)) + TOUCHING ? 'above' : rect.top >= Math.max(...boxes.map(({ bottom }) => bottom)) - TOUCHING ? 'below' : 'over',
        leftOfBar: bar !== undefined && rect.right <= bar.left + TOUCHING,
        covered: shownIn(menu, '.mdag-editor-bar-button').filter((button) => !isPressable(button)).map((button) => button.textContent ?? ''),
    };
}

const PANELS: ReadonlyArray<[string, string]> = [
    ['tags', '.mdag-editor-tag-panel'],
    ['color', '.mdag-editor-color-picker'],
    ['details-view', '.mdag-editor-flyout'],
];
const panelOf = ({ root }: Figure): string => PANELS.filter(([, selector]) => shownIn(root, selector).length > 0).map(([name]) => name).join('、') || 'none';

// 図の中にあり、検索バーと左のツールバーに隠れないか
function viewTest(figure: Figure): (rect: DOMRect) => boolean {
    const { root } = figure;
    const area = root.getBoundingClientRect();
    const covers = [barOf(figure), ...shownIn(root, '.mdag-editor-toolbox')].flatMap((part) => (part ? [part.getBoundingClientRect()] : []));
    return (rect) => within(rect, area) && covers.every((cover) => overlap(rect, cover) === null);
}

const placesOf = (figure: Figure): BoxPlaces =>
    new Map(
        drawnNodes(figure).map((node) => {
            const { left, top, width } = boxOf(node).getBoundingClientRect();
            return [nodeName(figure, node), [left, top, width]];
        }),
    );
const differs = (a: BoxPlaces, b: BoxPlaces): boolean => [...a].some(([name, place]) => b.get(name)?.some((value, side) => Math.abs(value - (place[side] ?? 0)) > MOVED));
// 段の始まりとも終わりとも違う形のコマ。同じ形が続くコマは 1 つに数える。
// 動いている途中で次の操作をした段では、そのあとも途中を通ったかを見たいので、最後に押してからのコマだけを数える
function midwayFramesOf(figure: Figure): number {
    const [first] = figure.frames;
    const last = placesOf(figure);
    if (!first) return 0;
    const midway = figure.frames.slice(figure.pressedAt).filter((places) => differs(places, first) && differs(places, last));
    return midway.filter((places, index) => index === 0 || differs(places, midway[index - 1] as BoxPlaces)).length;
}

const LOOKS = ['color', 'backgroundColor', 'borderTopColor', 'stroke', 'fill', 'strokeWidth', 'boxShadow', 'outlineStyle', 'fontSize', 'fontWeight'] as const;
const PARTS: ReadonlyArray<[string, string]> = [
    ['ノードの箱', '.mdag-node .mdag-box'],
    ['ノードの中身', '.mdag-node .mdag-content'],
    ['タグ', '.mdag-node .mdag-tags'],
    ['「i」の印', '.mdag-note-mark'],
    ['番号', '.mdag-id, .mdag-badge'],
    ['線', '.mdag-edge, .mdag-underline, .mdag-aggregate-point, .mdag-edge-badge'],
    ['開閉の丸', '.mdag-fold'],
    ['枠', '.mdag-frame'],
    ['枠の名前', '.mdag-frame-label'],
    ['凡例', '.mdag-legend, .mdag-editor-legend'],
    ['吹き出し', '.mdag-popover'],
    ['ツールバー', '.mdag-editor-toolbox'],
    ['コンテキストメニュー', '.mdag-editor-bar'],
    ['モードの切り替え', '.mdag-editor-segment'],
    ['スナックバーとヒント', '.mdag-editor-snackbar, .mdag-editor-hint'],
    ['選んだノードのつまみ', '.mdag-editor-handle, .mdag-editor-task-check'],
    ['検索の部品', '.mdag-search, .mdag-search-inside'],
];

// 検索バーと重なったときに、どちらが上に見えるかを読む部品
const COVERED_PARTS = ['凡例', 'モードの切り替え', 'コンテキストメニュー'];

function drawingOf({ root }: Figure): PartSeen[] {
    const origin = root.getBoundingClientRect();
    return PARTS.flatMap(([part, selector]) =>
        shownIn(root, selector).map((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
                part,
                text: nfc(element.textContent ?? ''),
                rect: [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height].map(round),
                look: { ...Object.fromEntries(LOOKS.map((key) => [key, style[key]])), opacity: String(round(opacityOf(element, root))) },
            };
        }),
    );
}

// 1 行の欄に入りきらない文字は端で隠れ、最後の 1 字ぶんは「…」に替わる
function isUncut(part: Element, line: Element): boolean {
    const [inner, outer] = [part.getBoundingClientRect(), line.getBoundingClientRect()];
    const ellipsis = line.scrollWidth > line.clientWidth ? Number.parseFloat(getComputedStyle(line).fontSize) : 0;
    return inner.left >= outer.left - TOUCHING && inner.right <= outer.right - ellipsis + TOUCHING;
}

function readBar(figure: Figure): Pick<Seen, 'bar' | 'text' | 'textSelected' | 'count' | 'current' | 'rows' | 'rowDetails' | 'currentRowVisible' | 'checkboxes' | 'barParts' | 'barCorner' | 'barCovers' | 'checkboxesBelowInput' | 'listBelowInput'> {
    const bar = barOf(figure);
    if (!bar) {
        return { bar: 'closed', text: null, textSelected: false, count: '', current: 'none', rows: [], rowDetails: {}, currentRowVisible: false, checkboxes: {}, barParts: [], barCorner: null, barCovers: [], checkboxesBelowInput: false, listBelowInput: false };
    }
    const input = bar.querySelector<HTMLInputElement>('.mdag-search-input');
    const count = shownIn(bar, '.mdag-search-count')[0];
    const list = shownIn(bar, '.mdag-search-list')[0];
    const rows = shownIn(bar, '.mdag-search-item');
    const selected = rows.filter((row) => row.getAttribute('aria-selected') === 'true');
    const area = figure.root.getBoundingClientRect();
    const rect = bar.getBoundingClientRect();
    const inputBottom = input?.getBoundingClientRect().bottom ?? Infinity;
    const boxes = CHECKBOXES.map((label) => checkboxOf(bar, label));
    const text = (row: Element, selector: string): string => nfc(shownIn(row, selector)[0]?.textContent ?? '');
    const known = new Set<Element | null>([input, ...Object.keys(BUTTONS).map((name) => buttonOf(bar, name)), ...boxes]);
    const covers = (selector: string): boolean =>
        shownIn(figure.root, selector).some((part) => {
            const shared = overlap(rect, part.getBoundingClientRect());
            const hit = shared && document.elementFromPoint(shared.left + shared.width / 2, shared.top + shared.height / 2);
            return hit !== null && bar.contains(hit);
        });
    return {
        bar: 'open',
        text: input?.value ?? null,
        textSelected: input !== null && input.value !== '' && input.selectionStart === 0 && input.selectionEnd === input.value.length,
        count: count?.textContent ?? '',
        current: selected.length === 0 ? 'none' : selected.map((row) => rowName(figure, row)).join('、'),
        rows: rows.map((row) => rowName(figure, row)),
        rowDetails: Object.fromEntries(
            rows.map((row) => {
                const excerpt = shownIn(row, '.mdag-search-excerpt')[0];
                const name = row.querySelector('.mdag-search-name');
                const hits = [...(name?.querySelectorAll('mark') ?? [])];
                const lineHeight = excerpt ? Number.parseFloat(getComputedStyle(excerpt).lineHeight) : 1;
                return [
                    rowName(figure, row),
                    {
                        badges: shownIn(row, '.mdag-search-mark').map((mark) => mark.textContent ?? ''),
                        path: text(row, '.mdag-search-path'),
                        excerpt: text(row, '.mdag-search-excerpt'),
                        excerptLines: excerpt ? Math.round(excerpt.getBoundingClientRect().height / lineHeight) : 0,
                        places: text(row, '.mdag-search-more'),
                        name: nfc(name?.textContent ?? ''),
                        colored: hits.map((mark) => nfc(mark.textContent ?? '')),
                        coloredInView: name !== null && hits.length > 0 && hits.every((mark) => isUncut(mark, name)),
                    },
                ];
            }),
        ),
        currentRowVisible: selected.length === 1 && list !== undefined && within((selected[0] as Element).getBoundingClientRect(), list.getBoundingClientRect()),
        checkboxes: Object.fromEntries(CHECKBOXES.flatMap((label, index) => (boxes[index] ? [[label, boxes[index].checked]] : []))),
        barParts: [
            ...(isShown(input) ? ['入力欄'] : []),
            ...(count && count.textContent !== '' ? ['件数'] : []),
            ...Object.keys(BUTTONS).filter((name) => isShown(buttonOf(bar, name))),
            ...CHECKBOXES.filter((_, index) => isShown(boxes[index])),
            ...(rows.length > 0 ? ['一覧'] : []),
            ...shownIn(bar, 'button, input').filter((part) => !known.has(part)).map((part) => `ほかの部品 (${part.getAttribute('aria-label') ?? part.textContent})`),
        ],
        barCorner: `${rect.left + rect.width / 2 > area.left + area.width / 2 ? '右' : '左'}${rect.top + rect.height / 2 < area.top + area.height / 2 ? '上' : '下'}`,
        barCovers: PARTS.filter(([part, selector]) => COVERED_PARTS.includes(part) && covers(selector)).map(([part]) => part),
        checkboxesBelowInput: boxes.every((box) => box !== null && box.getBoundingClientRect().top > inputBottom),
        listBelowInput: list !== undefined && list.getBoundingClientRect().top > inputBottom,
    };
}

function readFigure(figure: Figure, elements: StageElements | null, lastKey: KeyboardEvent | null): Seen {
    const { root, view, editor } = figure;
    const area = root.getBoundingClientRect();
    const isInView = viewTest(figure);
    const insides = insidesOf(figure);
    const nodes = drawnNodes(figure).map((node) => ({ node, name: nodeName(figure, node), rect: boxOf(node).getBoundingClientRect() }));
    const frames = framesOf(figure);
    const labels = frames.flatMap(({ label, name }) => (label ? [{ label, name, rect: label.getBoundingClientRect() }] : []));
    const currentColor = colorOf(root, '--markdag-search-current-bg');
    const markColors = [currentColor, root.classList.contains('markdag-dark') ? DARK_MARK : colorOf(root, '--markdag-search-bg')];
    const marked = nodes.filter(({ node }) => getComputedStyle(boxOf(node)).boxShadow.includes(currentColor));
    const markedFrames = frames.filter(({ outline }) => getComputedStyle(outline).stroke === currentColor);
    const popover = shownIn(root, '.mdag-popover')[0] ?? null;
    const popoverName = popover ? nameOf(figure, Number(popover.dataset.id)) : 'none';
    const lines = shownIn(root, '.mdag-edge');
    // スクロールで隠れている文字は、見えていない
    const isTextInView = (range: Range): boolean =>
        [...range.getClientRects()].some((rect) => {
            if (!isInView(rect)) return false;
            for (let at = range.startContainer.parentElement; at && at !== root; at = at.parentElement) {
                const { overflowX, overflowY } = getComputedStyle(at);
                if ((overflowX !== 'visible' || overflowY !== 'visible') && !within(rect, at.getBoundingClientRect())) return false;
            }
            return true;
        });
    const currentScopes = marked.flatMap(({ node, name }) => [boxOf(node), ...(popover && popoverName === name ? [popover] : [])]);
    const { x, y, k } = view.getTransform();
    const content = nodes[0]?.node.querySelector('.mdag-content');
    const nameInput = shownIn(root, '.mdag-editor-name-input')[0] as HTMLInputElement | undefined;
    const details = shownIn(root, '.mdag-editor-details-editor textarea')[0] as HTMLTextAreaElement | undefined;
    return {
        ...readBar(figure),
        marks: [...marked.map(({ name }) => name), ...markedFrames.map(({ name }) => name)],
        drawn: nodes.map(({ name }) => name),
        faded: nodes.filter(({ node }) => opacityOf(boxOf(node), root) < FADED_BELOW).map(({ name }) => name),
        lines: { all: lines.length, faded: lines.filter((line) => opacityOf(line, root) < FADED_BELOW).length },
        colored: Object.fromEntries([
            ...nodes.map(({ node, name }) => [name, coloredTexts(boxOf(node))]),
            ...labels.map(({ label, name }) => [name, [...label.querySelectorAll('.mdag-search-hit')].map((hit) => nfc(hit.textContent ?? ''))]),
        ]),
        popoverColored: popover ? coloredTexts(popover) : [],
        insides: Object.fromEntries(insides.map(({ label, name }) => [name, shownText(label)])),
        insideDots: insides.filter(({ label }) => isRound(label)).map(({ name }) => name),
        insideCovers: coveredByInsides(figure, insides),
        insideGaps: Object.fromEntries(insides.map(({ name, gap }) => [name, round(gap)])),
        infoColored: nodes.filter(({ node }) => shownIn(node, '.mdag-note-mark').some((mark) => markColors.includes(getComputedStyle(mark).backgroundColor))).map(({ name }) => name),
        folded: foldedNames(figure),
        popover: popoverName,
        inView: Object.fromEntries([...nodes, ...labels].map(({ name, rect }) => [name, isInView(rect)])),
        places: Object.fromEntries([...nodes, ...labels].map(({ name, rect }) => [name, [round(rect.left - area.left), round(rect.top - area.top)]])),
        popoverInView: popover !== null && isInView(popover.getBoundingClientRect()),
        matchInView: currentScopes.some((scope) => rangesIn(scope).some(isTextInView)),
        textSize: content ? Number.parseFloat(getComputedStyle(content).fontSize) * k : 0,
        transform: { x, y, k },
        closedDuring: [...figure.closed],
        seenDuring: [...figure.viewed],
        midwayFrames: midwayFramesOf(figure),
        foldNotices: structuredClone(figure.notices),
        focus: focusOf(figure, elements),
        leftToBrowser: lastKey === null ? null : !lastKey.defaultPrevented,
        source: figure.source(),
        changes: figure.changes,
        diagnostics: figure.diagnostics().map(({ code, severity }) => ({ code, severity })),
        mode: editor?.getMode() ?? 'view',
        selection: selectionOf(figure),
        input: nameInput ? (nameInput.dataset.for === 'group' ? 'group-name' : 'name') : details ? 'details' : 'none',
        inputValue: nameInput?.value ?? details?.value ?? null,
        tool: root.dataset.editorTool ?? 'none',
        panel: panelOf(figure),
        menu: menuOf(figure),
        drawing: drawingOf(figure),
    };
}

// ---- 押す点 ----

function pointOf(figure: Figure, elements: StageElements | null, target: Record<string, unknown>): Spot {
    const { root } = figure;
    const [[kind = '', value] = []] = Object.entries(target);
    const bar = (): HTMLElement => {
        const found = barOf(figure);
        if (!found) throw new Error('検索バーが出ていない');
        return found;
    };
    const spotOf = (element: Element | null | undefined, avoid: string | null = null): Spot => {
        if (!isShown(element)) throw new Error(`押す相手が出ていない: ${kind} ${String(value)}`);
        const spot = spotIn(element, avoid);
        if (!spot) throw new Error(`押す相手が、画面の外にあるか、ほかのものに隠れている: ${kind} ${String(value)}`);
        return spot;
    };
    if (kind === 'node') {
        const content = root.querySelector(`.mdag-node[data-id="${idOf(figure, value)}"] .mdag-content`);
        return spotOf(content?.querySelector(':scope > .mdag-task-label') ?? content, '.mdag-tags, .mdag-details, .mdag-note-mark, svg');
    }
    if (kind === 'fold') return spotOf(root.querySelector(`.mdag-fold[data-id="${idOf(figure, value)}"]`));
    if (kind === 'row') {
        const row = [...bar().querySelectorAll('.mdag-search-item')].find((item) => rowName(figure, item) === nfc(String(value)));
        const list = row?.parentElement;
        if (row && list) {
            // 人が一覧を送るのと同じに、行が見える所まで一覧だけを送る
            const [inner, outer] = [row.getBoundingClientRect(), list.getBoundingClientRect()];
            if (inner.top < outer.top) list.scrollTop -= outer.top - inner.top;
            else if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom;
        }
        return spotOf(row);
    }
    if (kind === 'inside') return spotOf(insidesOf(figure).find(({ name }) => name === nfc(String(value)))?.label);
    if (kind === 'info') return spotOf(root.querySelector(`.mdag-node[data-id="${idOf(figure, value)}"] .mdag-note-mark`));
    if (kind === 'legend_color') {
        const row = shownIn(root, '.mdag-editor-legend-row').find((item) => nfc(item.querySelector('.mdag-editor-legend-name')?.textContent ?? '') === nfc(String(value)));
        return spotOf(row?.querySelector('.mdag-editor-legend-chip'));
    }
    if (kind === 'tool') return spotOf(shownIn(root, '.mdag-editor-tool').find((button) => button.textContent?.trim() === TOOLS[String(value)]));
    if (kind === 'button') return spotOf(buttonOf(bar(), String(value)));
    if (kind === 'checkbox') return spotOf(checkboxOf(bar(), String(value)));
    if (kind === 'checkbox_text') return spotOf(checkboxOf(bar(), String(value))?.closest('label'), 'input');
    if (kind === 'empty') {
        const spot = emptySpot(figure);
        if (!spot) throw new Error('図の中に、何もない所が見つからない');
        return spot;
    }
    if (kind === 'outside') return spotOf(value === 'input' ? elements?.input : elements?.blank);
    if (kind === 'handle') return spotOf(root.querySelector(`.mdag-editor-handle[data-handle="${String(value)}"]`));
    if (kind === 'menu') return spotOf(shownIn(root, `.mdag-editor-bar-button[data-command="${String(value)}"]`)[0]);
    if (kind === 'segment') return spotOf(root.querySelector(`.mdag-editor-segment button[data-mode="${String(value)}"]`));
    throw new Error(`押す相手の書き方が読めない: ${JSON.stringify(target)}`);
}

// ---- 図を描く ----

// 描いているもの全部の左の端と縦の中央を、決まった所に置く
function placeAll(figure: Figure, left: number): void {
    const { root, view } = figure;
    const at = view.getTransform();
    view.setTransform({ ...at, k: 1 });
    const area = root.getBoundingClientRect();
    const rects = [...drawnNodes(figure).map((node) => boxOf(node)), ...framesOf(figure).flatMap(({ outline, label }) => (label ? [outline, label] : [outline]))].map((element) => element.getBoundingClientRect());
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const now = view.getTransform();
    view.setTransform({ x: now.x + area.left + area.width * left - Math.min(...rects.map((rect) => rect.left)), y: now.y + area.top + area.height / 2 - (top + bottom) / 2, k: 1 });
}

export function createSearchStage(entries: MarkdagEntries | null, elements: StageElements | null): SearchStage {
    let figures: Figure[] = [];
    let lastKey: KeyboardEvent | null = null;
    let watching = 0;
    const notePress = (): void => {
        for (const figure of figures) figure.pressedAt = figure.frames.length;
    };
    window.addEventListener(
        'keydown',
        (event) => {
            if (MODIFIERS.includes(event.key)) return;
            lastKey = event;
            notePress();
        },
        true,
    );
    window.addEventListener('pointerdown', notePress, true);

    const figureAt = (index: number): Figure => {
        const figure = figures[index];
        if (!figure) throw new Error('図がない');
        return figure;
    };
    const forget = (): void => {
        lastKey = null;
        for (const figure of figures) {
            figure.changes = 0;
            figure.notices.length = 0;
            figure.closed.clear();
            figure.viewed.clear();
            figure.frames.length = 0;
            figure.pressedAt = 0;
        }
    };
    const shapeNow = (): string =>
        figures
            .map(({ root, view }) => {
                const places = [...root.querySelectorAll<HTMLElement>('.mdag-node, .mdag-popover, .mdag-search, .mdag-search-inside')].map((element) => {
                    const { left, top, width, height } = element.getBoundingClientRect();
                    return [left, top, width, height];
                });
                return JSON.stringify([places, view.getTransform(), root.hasAttribute('data-lod')]);
            })
            .join();
    const settle = async (): Promise<void> => {
        let last = '';
        for (let still = 0, waited = 0; still < SETTLED_FRAMES; waited += 1) {
            if (waited > LONGEST_WAIT) throw new Error('図の動きが止まらない');
            await frame();
            const now = shapeNow();
            still = now === last ? still + 1 : 0;
            last = now;
        }
    };
    const moving = async (): Promise<void> => {
        const nodes = (): string => JSON.stringify(figures.map((figure) => [...placesOf(figure)]));
        let last = nodes();
        for (let waited = 0; waited < STARTING_FRAMES; waited += 1) {
            await frame();
            const now = nodes();
            if (now !== last) return;
            last = now;
        }
        throw new Error('次の操作をする前に、図の動きが終わっていた (途中の位置が見えない)');
    };
    const ready = async (plan: MountPlan): Promise<void> => {
        await document.fonts.ready;
        await settle();
        for (const figure of figures) placeAll(figure, plan.left);
        await settle();
        forget();
    };
    // 段の間、毎コマ、閉じている枝、全体が見えているもの、ノードの所を控える
    const watch = (): void => {
        cancelAnimationFrame(watching);
        const look = (): void => {
            for (const figure of figures) {
                for (const name of foldedNames(figure)) figure.closed.add(name);
                const isInView = viewTest(figure);
                for (const node of drawnNodes(figure)) if (isInView(boxOf(node).getBoundingClientRect())) figure.viewed.add(nodeName(figure, node));
                for (const { label, name } of framesOf(figure)) if (label && isInView(label.getBoundingClientRect())) figure.viewed.add(name);
                figure.frames.push(placesOf(figure));
            }
            watching = requestAnimationFrame(look);
        };
        look();
    };

    const draw = (root: HTMLElement, source: string, plan: MountPlan): Figure => {
        if (!entries) throw new Error('図を描く入口がない');
        const figure = { root, editor: null, changes: 0, notices: [], closed: new Set<string>(), viewed: new Set<string>(), frames: [], pressedAt: 0 } as unknown as Figure;
        const onFoldChange = (folded: number[], byUser: boolean): void => void figure.notices.push({ by_user: byUser, folded: folded.map((id) => nameOf(figure, id)) });
        const onChange = (): void => void (figure.changes += 1);
        const search = plan.search === null ? {} : { search: plan.search };
        const animate = plan.animate === null ? {} : { animate: plan.animate };
        const resolveIcon = (ref: string): string | null => plan.logos[ref] ?? null;
        if (plan.by === 'editor') {
            const editor = entries.mountEditor(root, source, { injectStyle: false, theme: plan.theme, mode: plan.mode, onChange, onFoldChange, resolveIcon, ...search, ...animate });
            return Object.assign(figure, { editor, view: editor.view, source: () => editor.getSource(), diagnostics: () => editor.diagnostics, update: (text: string) => void editor.setSource(text), destroy: () => editor.destroy() });
        }
        if (plan.by === 'render') {
            const diagram = entries.render(root, source, { injectStyle: false, theme: plan.theme, onChange, onFoldChange, resolveIcon, ...search, ...animate });
            return Object.assign(figure, { view: diagram.view, source: () => diagram.source, diagnostics: () => diagram.diagnostics, update: (text: string) => void diagram.update(text), destroy: () => diagram.destroy() });
        }
        const view = new entries.MarkdagView(root, { onFoldChange });
        view.setOptions({ theme: plan.theme, ...animate });
        let current = source;
        let found: ReturnType<Figure['diagnostics']> = [];
        const show = (text: string): void => {
            const parsed = entries.parseDocument(text);
            const model = entries.buildModel(parsed.nodes, parsed.frontmatter, text);
            current = text;
            found = model.diagnostics;
            view.setDocument(parsed, model);
        };
        show(source);
        return Object.assign(figure, { view, source: () => current, diagnostics: () => found, update: show, destroy: () => view.destroy() });
    };

    return {
        async mount(plan) {
            if (!elements) throw new Error('図を置く要素がない');
            for (const figure of figures) figure.destroy();
            figures = [];
            Object.defineProperty(Navigator.prototype, 'platform', { get: () => plan.platform, configurable: true });
            for (const [index, root] of elements.figures.entries()) {
                root.replaceChildren();
                Object.assign(root.style, { width: `${plan.width}px`, height: `${plan.height}px`, display: index < plan.sources.length ? '' : 'none' });
            }
            (document.activeElement as HTMLElement | null)?.blur();
            figures = plan.sources.map((source, index) => draw(elements.figures[index] as HTMLElement, source, plan));
            await ready(plan);
        },
        async adopt(plan) {
            interface Opened {
                view: MarkdagView;
                diagnostics: Array<{ code: string; severity: string }>;
                destroy(): void;
            }
            const opened = (): Opened | undefined => (window as unknown as { markdagStandalone?: Opened }).markdagStandalone;
            for (let waited = 0; !opened(); waited += 1) {
                if (waited > LONGEST_WAIT) throw new Error('単体 HTML の図が開かない');
                await frame();
            }
            const { view, diagnostics, destroy } = opened() as Opened;
            const figure: Figure = {
                root: document.querySelector('.mdag-standalone') as HTMLElement,
                view,
                editor: null,
                source: () => plan.sources[0] ?? '',
                diagnostics: () => diagnostics,
                update: null,
                destroy,
                changes: 0,
                notices: [],
                closed: new Set(),
                viewed: new Set(),
                frames: [],
                pressedAt: 0,
            };
            view.addHooks({ onFoldChange: (folded, byUser) => void figure.notices.push({ by_user: byUser, folded: folded.map((id) => nameOf(figure, id)) }) });
            figures = [figure];
            await ready(plan);
        },
        settle,
        moving,
        beginStep() {
            const changes = figures.map((figure) => figure.changes);
            forget();
            // 呼ばれた回数だけは、描いてからの数
            figures.forEach((figure, index) => (figure.changes = changes[index] ?? 0));
            watch();
        },
        pointOf: (target, figure) => pointOf(figureAt(figure), elements, target),
        place({ node, at: [across, down], zoom }, index) {
            const figure = figureAt(index);
            const { root, view } = figure;
            const element = root.querySelector(`.mdag-node[data-id="${idOf(figure, node)}"] .mdag-box`);
            if (!isShown(element)) throw new Error(`「${node}」が描かれていないので、置けない`);
            const rect = element.getBoundingClientRect();
            const area = root.getBoundingClientRect();
            const { x, y, k } = view.getTransform();
            const next = zoom ?? k;
            const [diagramX, diagramY] = [(rect.left + rect.width / 2 - area.left - x) / k, (rect.top + rect.height / 2 - area.top - y) / k];
            view.setTransform({ x: area.width * across - diagramX * next, y: area.height * down - diagramY * next, k: next });
        },
        update(text, index) {
            const { update } = figureAt(index);
            if (!update) throw new Error('この図は、文書を差し替えられない');
            update(text);
        },
        callApi(name, index) {
            if (!entries) throw new Error('公開の API の入口がない');
            const search = entries.attachSearch(figureAt(index).view);
            if (name === 'search.open') search.open();
            else if (name === 'search.close') search.close();
            else if (name !== 'search.attach') throw new Error(`知らない API: ${name}`);
        },
        read: (index) => readFigure(figureAt(index), elements, lastKey),
        selectField() {
            const field = document.activeElement;
            if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error('文字を打つ欄にフォーカスがない');
            field.select();
        },
    };
}
