// 中身の差分 (ContentDiff) を、描いた DOM に文字の印として当てる。見出し、詳細、吹き出しの 3 か所が同じ関数を使う。
// 描いた DOM を前からたどって列にし、差分の並びと突き合わせて、増えた文字を囲み、消えた中身を元の場所に差し込む。
// 合わなければ語の印を 1 つも付けず、部品を丸ごと枠で囲む。
// 消えた中身は、文字と、決めた要素だけで組み立てる (前のドキュメントの文字を HTML として読まない)
import type { ContentDiff, ContentPart } from '../../diff/diff';
import { runAll } from '../../run-all';
import { drawnLines, goneCode, redrawnCode } from './code-lines';
import { alignContent, baseLines, type Atom, type CodePart, type ContentMark, type Spot } from './content-align';
import { addClass, deletedSpan, FRAMED, GONE, insertBefore, KEPT, NEW_LOGO, type Undo, WHOLE, wrapText } from './dom-marks';

export interface ContentMarks {
    // 付ける前の DOM に戻す
    undo: Undo;
    // 描き直すあいだ DOM から外してある元の要素。中身の全体にあとからかける処理は、これにもかける
    held: HTMLElement[];
}

// 消えたロゴを描く。絵がないときの形も、これが決める
export type DrawIcon = (alias: string) => Node;
const writtenIcon: DrawIcon = (alias) => document.createTextNode(`:${alias}:`);

type Enclosure = Extract<ContentPart, { kind: 'open' | 'close' }>['of'];
type GoneMark = Extract<ContentMark, { kind: 'delete' }>;
// 足す場所の親と、すぐ後ろに来るもの
type Slot = [Node, Node | null];

// 隣に並んでいる、同じ種類の囲みと、その並びの中での場所。name は囲みの要素の名前
interface Beside {
    kind: 'item' | 'row' | 'cell';
    parent: Node;
    before: Node | null;
    name: string;
}

// 列の 1 つの、DOM での場所
interface Place {
    // 文字なら文字のノード。囲みの始まりと終わりなら、その要素
    node: Text | Element;
    // 文字のノードの中での始まり
    start: number;
    // この 1 つのすぐ外の囲み
    within: Element;
    // 中に印を足せない要素 (SVG、数式の要素、入力欄など) の中の文字なら、その要素
    holder: Element | null;
}

const ENCLOSURES: Record<string, Enclosure> = {
    ...Object.fromEntries(['li', 'dt', 'dd'].map((name) => [name, 'item' as const])),
    ...Object.fromEntries(['td', 'th'].map((name) => [name, 'cell' as const])),
    tr: 'row',
    ...Object.fromEntries(
        [
            ...['address', 'article', 'aside', 'blockquote', 'caption', 'center', 'details', 'dialog', 'div', 'fieldset', 'figcaption', 'figure', 'footer', 'form'],
            ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'legend', 'main', 'nav', 'p', 'plaintext', 'search', 'section', 'summary', 'xmp'],
        ].map((name) => [name, 'block' as const]),
    ),
};
// 中を文字としてだけ読む要素。改行は行の切れ目になる
const RAW_TEXT = new Set(['iframe', 'noembed', 'noframes', 'plaintext', 'textarea', 'title', 'xmp']);
const UNDRAWN = new Set(['script', 'style']);
const LOCKED = new Set([...RAW_TEXT, 'math', 'option', 'select', 'svg']);

// roots は、続けて 1 つの中身になる要素 (複数の引用ブロックに分かれた詳細など)。
// isHeading なら、詳細の引用ブロックを読まず、1 行目を包む段落を囲みとして数えない (差分の計算と同じ読み方)
export function markContent(roots: readonly HTMLElement[], diff: ContentDiff, { isHeading, drawIcon = writtenIcon }: { isHeading: boolean; drawIcon?: DrawIcon }): ContentMarks {
    const { atoms, places } = new ContentReader(isHeading).read(roots);
    const marks = alignContent(atoms, diff)?.marks;
    if (marks?.some((mark) => isSeen(mark, atoms))) return new Marker(atoms, places, roots, drawIcon).apply(marks);
    const undos = [keepContent(roots, isHeading), ...roots.map((root) => addClass(root, WHOLE))];
    return { undo: () => runAll(undos), held: [] };
}

// 印を付けずに、ぼかさないで残す (飾りとリンク先だけの変更と、丸ごと囲むとき)。見出しなら、詳細の引用ブロックには触らない。
// ぼかしは中身の要素の全体にかかるので、中身の要素そのものではなく、その子に目印を付けて外す
export function keepContent(roots: readonly HTMLElement[], isHeading: boolean): Undo {
    const undos = roots.flatMap((root) =>
        [...root.childNodes].flatMap((node) => {
            if (node instanceof Element) return isHeading && node.matches('.mdag-details') ? [] : [addClass(node, KEPT)];
            if (!(node instanceof Text) || node.data.trim() === '') return [];
            const span = document.createElement('span');
            span.className = KEPT;
            return [wrapText(node, 0, node.length, span)];
        }),
    );
    return () => runAll(undos);
}

// 画面に出る種類か。囲みと改行だけでは、見るものがない
const isDrawn = (kind: Atom['kind'] | undefined): boolean => kind !== 'open' && kind !== 'close' && kind !== 'break';

const isWritten = (text: string): boolean => text.trim() !== '';

// 消えた中身に、並べて見るものがあるか。空白だけの文字と、空白の行しかないコードは、並べても何も見えない
export const hasDrawnContent = ({ parts }: ContentDiff): boolean =>
    parts.some((part) => {
        if (part.kind === 'text') return isWritten(part.text);
        if (part.kind === 'code') return baseLines(part).some(isWritten);
        return isDrawn(part.kind);
    });

// 消えた中身だけを並べたもの (丸ごと消えた詳細)
export function goneContent({ parts }: ContentDiff, drawIcon: DrawIcon = writtenIcon): DocumentFragment {
    const fragment = document.createDocumentFragment();
    fragment.append(...elementsOf(treeOf(parts), drawIcon));
    return fragment;
}

// 画面に出る印になるか (段落の切れ目だけの変更は、印にする文字がない)
function isSeen(mark: ContentMark, atoms: readonly Atom[]): boolean {
    return mark.kind === 'delete' ? mark.parts.some(({ kind }) => isDrawn(kind)) : isDrawn(atoms[mark.atom]?.kind);
}

class ContentReader {
    private readonly atoms: Atom[] = [];
    private readonly places: Place[] = [];
    private root: Element | null = null;

    constructor(private readonly isHeading: boolean) {}

    read(roots: readonly HTMLElement[]): { atoms: Atom[]; places: Place[] } {
        for (const root of roots) {
            this.root = root;
            this.children(root, root, null);
        }
        return { atoms: this.atoms, places: this.places };
    }

    private put(atom: Atom, node: Text | Element, within: Element, holder: Element | null, start = 0): void {
        this.atoms.push(atom);
        this.places.push({ node, start, within, holder });
    }

    private children(parent: Element, within: Element, holder: Element | null): void {
        for (const child of parent.childNodes) {
            if (child instanceof Text) this.text(child, within, holder);
            else if (child instanceof Element) this.element(child, parent, within, holder);
        }
    }

    private text(node: Text, within: Element, holder: Element | null): void {
        if (holder === null || !RAW_TEXT.has(holder.localName)) return this.put({ kind: 'text', text: node.data }, node, within, holder);
        let start = 0;
        for (const line of node.data.split('\n')) {
            if (start > 0) this.put({ kind: 'break' }, holder, within, holder);
            this.put({ kind: 'text', text: line }, node, within, holder, start);
            start += line.length + 1;
        }
    }

    private element(element: Element, parent: Element, within: Element, holder: Element | null): void {
        const name = element.localName;
        if (UNDRAWN.has(name)) return;
        if (holder === null && this.whole(element, within)) return;
        if (this.isHeading && parent === this.root && element.matches('.mdag-details')) return;
        const of = ENCLOSURES[name];
        const inner = holder ?? (LOCKED.has(name) ? element : null);
        if (of === undefined || (holder !== null && !RAW_TEXT.has(name)) || this.isFirstParagraph(element, parent)) return this.children(element, within, inner);
        this.put({ kind: 'open', of }, element, within, null);
        this.children(element, element, inner);
        this.put({ kind: 'close', of }, element, within, null);
    }

    // 中を読まずに 1 つとして数えるもの
    private whole(element: Element, within: Element): boolean {
        const name = element.localName;
        const atom = ((): Atom | null => {
            if (name === 'br') return { kind: 'break' };
            if (name === 'img') return { kind: 'image' };
            if (name === 'pre' || name === 'listing') return { kind: 'code', lines: drawnLines(element) };
            if (name === 'span' && element.className === 'mdag-math') return { kind: 'math', block: false };
            if (name === 'div' && element.className === 'mdag-math-block') return { kind: 'math', block: true };
            const alias = element.getAttribute('data-icon');
            return name === 'span' && element.className === 'mdag-icon' && alias !== null ? { kind: 'icon', alias } : null;
        })();
        if (atom !== null) this.put(atom, element, within, null);
        return atom !== null;
    }

    // 1 行目を包む、解析が作った段落。番号付きの項目の番号は、この段落の中にある。前にコメントのある段落は、1 行目のものではない
    private isFirstParagraph(element: Element, parent: Element): boolean {
        if (!this.isHeading || parent !== this.root || element.localName !== 'p') return false;
        if (element.getAttributeNames().some((name) => name !== 'data-lines')) return false;
        const { previousSibling: before } = element;
        return before === null || (before === parent.firstChild && before instanceof Text && !isWritten(before.data));
    }
}

class Marker {
    private readonly undos: Undo[] = [];
    private readonly held: HTMLElement[] = [];
    // 増えた文字の印と、描き直したコード (元の要素から引く)。場所を探すとき、元の文字や要素の代わりに見る
    private readonly standIns = new Map<Node, Element>();
    // 今置いている、続けて消えた中身のうち、もう足したもの
    private readonly fresh = new Set<Node>();

    constructor(
        private readonly atoms: readonly Atom[],
        private readonly places: readonly Place[],
        private readonly roots: readonly HTMLElement[],
        private readonly drawIcon: DrawIcon,
    ) {}

    // 文字の位置がずれないよう、後ろの印から付ける
    apply(marks: readonly ContentMark[]): ContentMarks {
        for (const mark of [...marks].reverse()) {
            if (mark.kind === 'insert') this.insert(mark.atom, mark.from, mark.to);
            else if (mark.kind === 'code') this.redraw(mark.atom, mark.part);
            else this.placeGone(mark);
        }
        return { undo: () => runAll([...this.undos].reverse()), held: this.held };
    }

    private placeOf(atom: number): Place {
        return this.places[atom] as Place;
    }

    private insert(atom: number, from: number, to: number): void {
        const { node, start, holder } = this.placeOf(atom);
        const { kind } = this.atoms[atom] as Atom;
        if (holder !== null) this.undos.push(addClass(holder, FRAMED));
        else if (node instanceof Text) {
            this.undos.push(wrapText(node, start + from, start + to));
            if (start + from === 0) this.standIns.set(node, node.parentElement as Element);
        } else if (kind === 'math' || kind === 'image') this.undos.push(addClass(node, FRAMED));
        else if (kind === 'icon') this.undos.push(addClass(node, NEW_LOGO));
    }

    private redraw(atom: number, part: CodePart): void {
        const block = this.placeOf(atom).node as HTMLElement;
        const drawn = redrawnCode(block, part);
        block.replaceWith(drawn);
        this.standIns.set(block, drawn);
        this.held.push(block);
        this.undos.push(() => drawn.replaceWith(block));
    }

    private placeGone(mark: GoneMark): void {
        const { previous, next } = mark;
        const groups = groupsOf(treeOf(mark.parts));
        const container = this.containerOf(previous, next);
        const isMidLine = this.isMidLine(mark, container);
        let last: Element | null = null;
        this.fresh.clear();
        const add = (added: Element, [parent, before]: Slot): void => {
            added.setAttribute('data-diff-only', '');
            if (added.localName !== 'span') added.classList.add(GONE);
            this.undos.push(insertBefore(parent, added, before));
            this.fresh.add(added);
            last = added;
        };
        const addBlock = (added: Element): void =>
            add(added, last === null ? this.blockSlot(previous, next, container) : [container, childOf(container, last)?.nextSibling ?? null]);
        for (const [index, { kind, items }] of groups.entries()) {
            const beside = kind === 'inline' || kind === 'block' ? null : this.beside(kind, previous, next, last);
            // 行の途中から始まって消えたマスは、置く行がないので、行の中の文字にする
            const elements = elementsOf(kind === 'cell' && beside === null ? items.flatMap(flattened) : items, this.drawIcon);
            // 場所を決めると文字が分かれることがあるので、足すものがなければ決めない
            if (elements.length === 0) continue;
            if (beside !== null) {
                // 並んでいる項目、行、マスの隣に、同じ要素として 1 つずつ足す
                let { before } = beside;
                for (const element of elements.flatMap((element) => unwrapped(element, beside.kind))) {
                    const added = renamed(element, beside.name);
                    add(added, [beside.parent, before]);
                    before = added.nextSibling;
                }
                continue;
            }
            const slot = kind === 'inline' || isMidLine ? this.inlineSlot(mark, isMidLine || index === 0, index === groups.length - 1) : null;
            if (slot !== null) {
                for (const element of elements) add(element, slot);
                continue;
            }
            // 項目や行の間に、囲みの半分だけが消えた文字を置くときは、並びを切らないよう、同じ囲みに包む
            const gap = (['item', 'cell', 'row'] as const).map((name) => this.beside(name, previous, next, last)).find((found) => found !== null);
            if (gap) add(filled(gap.name, gap.kind === 'row' ? [filled('td', elements)] : elements), [gap.parent, gap.before]);
            else elements.forEach(addBlock);
        }
    }

    // 消えた中身が入る、すぐ外の囲み
    private containerOf(previous: Spot | null, next: Spot | null): Element {
        const outer = (spot: Spot, inside: 'open' | 'close'): Element => {
            const place = this.placeOf(spot.atom);
            return this.atoms[spot.atom]?.kind === inside ? (place.node as Element) : place.within;
        };
        if (previous !== null) return outer(previous, 'open');
        if (next !== null) return outer(next, 'close');
        return this.roots.at(-1) as Element;
    }

    private isInline(spot: Spot): boolean {
        const atom = this.atoms[spot.atom];
        return atom !== undefined && (atom.kind === 'text' || atom.kind === 'image' || atom.kind === 'icon' || (atom.kind === 'math' && !atom.block));
    }

    // 前後が、container の同じ子 (段落など) の中の文字か。段落をまたいで消えた中身も、その段落の中に置く
    private isMidLine({ previous, next }: GoneMark, container: Element): boolean {
        if (previous === null || next === null || !this.isInline(previous) || !this.isInline(next)) return false;
        const child = childOf(container, this.placeOf(previous.atom).node);
        return child instanceof Element && child === childOf(container, this.placeOf(next.atom).node);
    }

    // 行の中で消えたものの場所。差し替えなら増えたもののすぐ前、ほかは同じ行の前の文字のすぐ後ろ。行の中に隣がなければ null
    private inlineSlot({ previous, next, joinsNext }: GoneMark, isFirst: boolean, isLast: boolean): Slot | null {
        const left = isFirst && previous !== null && this.isInline(previous) ? previous : null;
        const right = isLast && next !== null && this.isInline(next) ? next : null;
        if (right !== null && (joinsNext || left === null)) return this.slotAt(right, 'before');
        return left === null ? null : this.slotAt(left, 'after');
    }

    // container の子の並びの中での場所
    private blockSlot(previous: Spot | null, next: Spot | null, container: Element): Slot {
        const beside = (spot: Spot, side: 'before' | 'after'): Slot => {
            const { node, holder } = this.placeOf(spot.atom);
            if ((this.standIns.get(node) ?? holder ?? node).parentNode === container) return this.slotAt(spot, side);
            const child = childOf(container, node);
            return [container, child === null || side === 'before' ? child : this.nextOf(child)];
        };
        if (previous !== null && this.placeOf(previous.atom).node !== container) return beside(previous, 'after');
        if (next !== null && this.placeOf(next.atom).node !== container) return beside(next, 'before');
        if (previous !== null) return [container, container.firstChild];
        // タスクの記号の絵は、中身の頭に残す
        const mark = container.querySelector(':scope > svg:first-child, :scope > p:first-child > svg:first-child');
        return mark === null ? [container, null] : [mark.parentNode as Node, mark.nextSibling];
    }

    // 列の場所のすぐ前かすぐ後ろ。文字の途中なら、そこで分ける
    private slotAt(spot: Spot, side: 'before' | 'after'): Slot {
        const { node, start, holder } = this.placeOf(spot.atom);
        const at = start + spot.at;
        if (holder === null && node instanceof Text && at > 0) return [node.parentNode as Node, at < node.length ? node.splitText(at) : this.nextOf(node)];
        const target = this.standIns.get(node) ?? holder ?? node;
        return [target.parentNode as Node, side === 'before' ? target : this.nextOf(target)];
    }

    // 同じ続きの中で先に足したものは飛ばし、前から順に並ぶようにする
    private nextOf(node: Node): Node | null {
        let next = node.nextSibling;
        while (next !== null && this.fresh.has(next)) next = next.nextSibling;
        return next;
    }

    // 隣に並んでいる、同じ種類の囲み。なければ null
    private beside(kind: 'item' | 'row' | 'cell', previous: Spot | null, next: Spot | null, last: Element | null): Beside | null {
        const elementAt = (spot: Spot | null, edge: 'open' | 'close'): Element | null => {
            const atom = spot === null ? undefined : this.atoms[spot.atom];
            return spot !== null && atom?.kind === edge && atom.of === kind ? (this.placeOf(spot.atom).node as Element) : null;
        };
        if (last !== null && ENCLOSURES[last.localName] === kind) return { kind, parent: last.parentNode as Node, before: last.nextSibling, name: last.localName };
        const [left, right] = [elementAt(previous, 'close'), elementAt(next, 'open')];
        // 見出しの行のすぐ後ろで消えた行は、残った行の前に置く
        const isAfterHead = kind === 'row' && left?.parentElement?.localName === 'thead';
        if (left !== null && !(isAfterHead && right !== null)) return isAfterHead ? null : { kind, parent: left.parentNode as Node, before: left.nextSibling, name: left.localName };
        return right === null ? null : { kind, parent: right.parentNode as Node, before: right, name: right.localName };
    }
}

function childOf(container: Element, node: Node): Node | null {
    let child: Node | null = node;
    while (child !== null && child.parentNode !== container) child = child.parentNode;
    return child;
}

// ---- 消えた中身の組み立て ----

type Inline = Exclude<ContentPart, { kind: 'open' | 'close' | 'code' }>;
type GoneNode = { kind: 'inline'; part: Inline | null } | { kind: Enclosure; children: GoneNode[] } | { kind: 'code'; part: CodePart };
interface GoneGroup {
    kind: 'inline' | Enclosure;
    items: GoneNode[];
}

// 並びを、囲みの入れ子にする。対になる相手のない始まりと終わりは、行の切れ目として読む (inline の null)
function treeOf(parts: readonly ContentPart[]): GoneNode[] {
    const ends = new Map<number, number>();
    const starts: number[] = [];
    parts.forEach((part, index) => {
        if (part.kind === 'open') starts.push(index);
        const start = part.kind === 'close' ? starts.pop() : undefined;
        if (start !== undefined) ends.set(start, index);
    });
    const read = (from: number, to: number): GoneNode[] => {
        const nodes: GoneNode[] = [];
        for (let index = from; index < to; index += 1) {
            const part = parts[index] as ContentPart;
            const end = ends.get(index);
            if (part.kind === 'open' && end !== undefined) {
                nodes.push({ kind: part.of, children: read(index + 1, end) });
                index = end;
            } else if (isEdge(part)) nodes.push({ kind: 'inline', part: null });
            else nodes.push(part.kind === 'code' ? { kind: 'code', part } : { kind: 'inline', part });
        }
        return nodes;
    };
    return read(0, parts.length);
}

const isEdge = (part: ContentPart): part is Extract<ContentPart, { kind: 'open' | 'close' }> => part.kind === 'open' || part.kind === 'close';

// 囲みを外し、前後を行の切れ目にする
const flattened = (node: GoneNode): GoneNode[] => {
    if (node.kind === 'inline' || node.kind === 'code') return [node];
    return [{ kind: 'inline', part: null }, ...node.children.flatMap(flattened), { kind: 'inline', part: null }];
};

const groupKind = (node: GoneNode): GoneGroup['kind'] => {
    if (node.kind === 'code') return 'block';
    return node.kind === 'inline' && node.part?.kind === 'math' && node.part.block ? 'block' : node.kind;
};

// 続いた同じ種類をまとめる
function groupsOf(nodes: readonly GoneNode[]): GoneGroup[] {
    const groups: GoneGroup[] = [];
    for (const node of nodes) {
        const kind = groupKind(node);
        const last = groups.at(-1);
        if (last?.kind === kind) last.items.push(node);
        else groups.push({ kind, items: [node] });
    }
    return groups;
}

function elementsOf(nodes: readonly GoneNode[], drawIcon: DrawIcon): HTMLElement[] {
    return groupsOf(nodes).flatMap(({ kind, items }): HTMLElement[] => {
        if (kind === 'inline') return inlineElement(items, drawIcon);
        const elements = items.flatMap((item): HTMLElement[] => {
            if (item.kind === 'code') return [goneCode(item.part)];
            if (item.kind === 'inline') return item.part?.kind === 'math' ? [filled('div', [deletedSpan(item.part.tex)])] : [];
            return [filled(({ block: 'div', item: 'li', row: 'tr', cell: 'td' } as const)[item.kind], elementsOf(item.children, drawIcon))];
        });
        if (kind === 'item') return [filled('ul', elements)];
        return kind === 'row' ? [filled('table', [filled('tbody', elements)])] : elements;
    });
}

function filled(name: string, children: Node[]): HTMLElement {
    const element = document.createElement(name);
    element.append(...children);
    return element;
}

// 続いた行の中のものを、1 つの消えた文字にする。切れ目は、間にだけ改行を置く
function inlineElement(nodes: readonly GoneNode[], drawIcon: DrawIcon): HTMLElement[] {
    const content: Node[] = [];
    let isApart = false;
    for (const node of nodes) {
        const part = node.kind === 'inline' ? node.part : null;
        if (part === null || part.kind === 'break') {
            isApart = content.length > 0;
            continue;
        }
        if (isApart) content.push(document.createElement('br'));
        isApart = false;
        content.push(drawnPart(part, drawIcon));
    }
    return content.length === 0 ? [] : [deletedSpan(...content)];
}

function drawnPart(part: Exclude<Inline, { kind: 'break' }>, drawIcon: DrawIcon): Node {
    if (part.kind === 'image') {
        const image = document.createElement('img');
        image.src = part.src;
        image.alt = part.alt;
        return image;
    }
    return part.kind === 'icon' ? drawIcon(part.alias) : document.createTextNode(part.kind === 'text' ? part.text : part.tex);
}

// 組み立てたリストかテーブルから、項目か行を取り出す
const unwrapped = (element: Element, kind: Enclosure): Element[] => {
    if (kind === 'cell') return [element];
    return [...(kind === 'row' ? (element.firstElementChild ?? element) : element).children];
};

// 並びの相手と同じ名前の要素にする (見出しのマス、用語の説明など)
function renamed(element: Element, name: string): Element {
    return element.localName === name ? element : filled(name, [...element.childNodes]);
}
