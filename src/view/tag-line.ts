// ノードの箱の中の、タグの行と、その置き場所。行はタグを空白 1 つでつなげた並びで、GUI 編集では、タグごとの要素に分ける。
// 縦に並べる図 (markdag.tags.direction が TB) では、文字だけの行は間の空白を改行に替え、ロゴかリンクのある行はタグごとの要素に分ける。
// 縦に並べる図では、タグの行を題のすぐ下に置くので、題のあとのまとまり (詳細、コード、表、段落) を内容の要素から出して、
// タグの行のすぐ後ろの、もう 1 つの内容の要素 (続き) に入れる。箱には、並べ方を決める CSS のための印を付ける。
// 分けた並びと、分ける前の並びは、どちらからでももう一方に戻せる。
// 差分を出している間だけの、消えたタグだけの行は、続きがあれば、分けずに内容の要素の中の題のすぐ後ろに置く (外すときに、続きを動かさないため)
import type { TagKeyDef } from '../model/tags';
import type { NodeTag } from '../parse/document';
import { tagLineContent, type IconRenderContext, type TagLineStyle } from './icons';

// タグの行を題の下に置く箱と、そのうち題と続きに分けた箱、題がなく続きだけの箱、題の右に部品のある箱
const STACKED = 'mdag-stacked';
const PARTED = 'mdag-parted';
const UNTITLED = 'mdag-untitled';
const BESIDE = 'mdag-beside';
const AFTER = 'mdag-after';
// 消えたタグだけの行を、内容の要素の中で 1 行に置くための入れ物
const GONE_ROW = 'mdag-gone-tags';

// タスクのノードの内容のうち、詳細のブロック以外 (状態の絵と文字) を包む span のクラス。
// 中止の取り消し線を、詳細に及ぼさず文字にだけ引くための入れ物
export const TASK_LABEL_CLASS = 'mdag-task-label';

// 行に描くもの: タグ、タグのキーの定義、ロゴを引く文脈、描き方
export type TagLineContent = [tags: NodeTag[], tagKeys: TagKeyDef[], context: IconRenderContext | null, style: TagLineStyle];

// 行の中身を作り直す。ロゴは引けた分だけ文字の前に置き、リンクの付いた値は <a> にする。
// どちらもない行は、縦に並べる図でも文字だけにする (タグごとの要素は、ノードの多い図で最初の描画を遅くする)
export function fillTagLine(line: HTMLElement, ...[tags, tagKeys, context, style]: TagLineContent): void {
    const content = tagLineContent(tags, tagKeys, context, style);
    if ('text' in content) line.textContent = content.text;
    else line.innerHTML = content.html;
}

// ロゴの替わった行を、今の中身にする。リンクの <a> と、それを包むタグごとの要素は、描いてあるものを動かさずに残し、
// 周りの字とロゴだけを入れ替える (作り直すと、リンクからフォーカスが外れ、押している途中のクリックも起きない)。
// タグと描き方が前と同じで、差分の印を外してある行にだけ使う
export function redrawTagLogos(line: HTMLElement, ...content: TagLineContent): void {
    if (line.querySelector('a') === null) {
        fillTagLine(line, ...content);
        return;
    }
    const drawn = line.cloneNode(false) as HTMLElement;
    fillTagLine(drawn, ...content);
    replaceAround(line, drawn);
}

const heldParts = (part: Element): Element[] => [...part.querySelectorAll(':scope > :is(a, .mdag-tag)')];

function replaceAround(part: Element, drawn: Element): void {
    const [held, next] = [heldParts(part), heldParts(drawn)];
    for (const [index, element] of held.entries()) {
        const same = next[index];
        if (same !== undefined && element.localName !== 'a') replaceAround(element, same);
    }
    const isHeld = new Set<Node>(held);
    for (const node of [...part.childNodes]) if (!isHeld.has(node)) node.remove();
    let passed = 0;
    for (const node of [...drawn.childNodes]) {
        if (node === next[passed]) passed += 1;
        else part.insertBefore(node, held[passed] ?? null);
    }
}

const isBlankText = (node: Node): boolean => !(node instanceof Element) && (!(node instanceof Text) || node.data.trim() === '');
const isLabel = (node: Node | null): node is HTMLElement => node instanceof HTMLElement && node.classList.contains(TASK_LABEL_CLASS);
const isGone = (node: Node | undefined): boolean => node instanceof Element && node.hasAttribute('data-diff-only');

// 題の文と同じ行に並ばないもの。題の中の数式のブロックは、題の一部とみなす
const BLOCKS =
    'address, article, aside, blockquote, center, details, dialog, dir, div, dl, fieldset, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hgroup, hr, listing, main, menu, nav, ol, p, plaintext, pre, search, section, table, ul, xmp';
const isMath = (node: Node | undefined): boolean => node instanceof Element && node.classList.contains('mdag-math-block');
const isBlock = (node: Node): node is Element => node instanceof Element && node.matches(BLOCKS) && !isMath(node);
const isEmptyParagraph = (node: Node): boolean => node instanceof HTMLParagraphElement && node.attributes.length === 0 && !node.hasChildNodes();

// 何も描かれない並びか
const isBlank = (nodes: readonly Node[]): boolean =>
    nodes.every((node) => isBlankText(node) || isEmptyParagraph(node) || (isLabel(node) && isBlank([...node.childNodes])));

// 並びの index 番目の段落の終わり。数式のブロックのある段落は、HTML の読み方で前と後ろに分かれ、最後に中身も属性もない段落ができる。
// 段落のすぐ後ろの空白も含める (続きに残すと、タスクでは詳細の前に空白だけの包みができ、CSS がタグのすぐ下の詳細を見分けられない)
function paragraphEnd(nodes: readonly Node[], index: number): number {
    const next = nodes.findIndex((node, at) => at > index && !isGone(node));
    const last = isMath(nodes[next]) ? nodes.findIndex((node, at) => at > next && isEmptyParagraph(node)) : index;
    const end = (last < 0 ? next : last) + 1;
    const rest = nodes.findIndex((node, at) => at >= end && !isBlankText(node));
    return rest < 0 ? nodes.length : rest;
}

// 内容の並びのうち、題に残す数。題の文か、題を包む最初の段落まで。題がなければ 0。差分で消えた段落は、題に数えない
function titleLength(nodes: readonly Node[]): number {
    let hasTitle = false;
    for (const [index, node] of nodes.entries()) {
        if (isBlankText(node)) continue;
        if (!isBlock(node)) hasTitle = true;
        else if (hasTitle) return index;
        else if (!isGone(node)) return node.localName === 'p' ? paragraphEnd(nodes, index) : 0;
    }
    return hasTitle ? nodes.length : 0;
}

const childOf = (box: Element, name: string): HTMLElement | null => box.querySelector<HTMLElement>(`:scope > .${name}`);
// 題の入る要素。題のあとのまとまりを分けていない箱では、内容の全部が入る
const titleOf = (box: Element): HTMLElement | null => childOf(box, 'mdag-content');
const afterOf = (box: Element): HTMLElement | null => (box.classList.contains(PARTED) || box.classList.contains(UNTITLED) ? childOf(box, AFTER) : null);

// 内容の要素。分けていない箱では 1 つ、分けた箱では題と続きの 2 つ
export const contentParts = (box: Element): HTMLElement[] => [titleOf(box), afterOf(box)].filter((part) => part !== null);

// 消えたタグだけの行の入れ物。題の直後に置くので、内容の要素の直下か、タスクの包みの直下にある
export const goneRowOf = (box: Element): HTMLElement | null =>
    box.classList.contains(STACKED) ? box.querySelector<HTMLElement>(`:scope > .mdag-content > .${GONE_ROW}, :scope > .mdag-content > .${TASK_LABEL_CLASS} > .${GONE_ROW}`) : null;

// ノードの中のタグの行。消えたタグだけの行も含む
export const tagLineOf = (box: Element): HTMLElement | null => childOf(box, 'mdag-tags') ?? goneRowOf(box)?.querySelector<HTMLElement>(':scope > .mdag-tags') ?? null;

// 消えたタグだけの行を置く。返す関数は、行だけを外す。
// 差分が終わっても残る続きがなければ、ほかのタグの行と同じく箱の子にする (内容の要素の中に置くと、題の右の部品が、行の幅だけ右へずれる)
export function addGoneLine(box: HTMLElement, line: HTMLElement, isStacked: boolean): () => void {
    const title = titleOf(box);
    const nodes = title === null ? [] : nodesIn(title);
    const kept = titleLength(nodes);
    const label = title !== null && isLabel(title.firstChild) ? title.firstChild : null;
    const rest = [...nodes.slice(kept), ...(label === null || title === null ? [] : [...title.childNodes].slice(1))];
    if (!isStacked || title === null || isBlank(rest.filter((node) => !isGone(node)))) {
        box.append(line);
        return () => line.remove();
    }
    const row = document.createElement('div');
    row.className = GONE_ROW;
    row.dataset.diffOnly = '';
    row.append(line);
    box.classList.add(STACKED);
    if (label !== null && kept === 0) label.before(row);
    else if (label !== null && kept === nodes.length) label.after(row);
    else (label ?? title).insertBefore(row, nodes[kept] ?? null);
    return () => row.remove();
}

// 押した所が、内容の要素の中に置いた、消えたタグの行か。タグの行は内容ではないので、内容の操作 (タスクの切り替えなど) をしない
export const isOnGoneLine = ({ target }: Event): boolean => target instanceof Element && target.closest(`.${GONE_ROW}`) !== null;

// タグの行と、題のあとのまとまりの置き場所を、今の中身と isStacked (タグを縦に並べる図か) に合わせる。
// 要素を動かすのは、分け方が変わるときだけ (動かすと、フォーカスが外れ、iframe が読み直される)。続きの要素を作ったら、それを返す
export function arrangeContent(box: HTMLElement, isStacked: boolean): HTMLElement | null {
    const line = isStacked ? tagLineOf(box) : null;
    if (line === null && !box.classList.contains(STACKED)) return null;
    const title = titleOf(box);
    if (title === null) return null;
    box.classList.toggle(STACKED, line !== null);
    matchParts(box);
    const after = afterOf(box);
    if (after !== null) {
        moveBlanks(title, after);
        if (line !== null && isInPlace(title, after)) return null;
        join(box, title, after);
    }
    return line?.parentElement === box ? split(box, title, line) : null;
}

// 題の右に並ぶ部品のうち、要素があれば見えているもの。i のボタンは要素が見えないまま残るので、見せるのと同じ条件で CSS が並べ方を決める
const PARTS = ':scope > :is(.mdag-bands, .mdag-labels, .mdag-badge, .mdag-diff-chips)';

// 箱の並べ方を、今ある部品に合わせる。部品のない箱は上から積むだけで、部品のある箱だけを格子で並べる (格子は配置の計算が重い)。
// 描いたあとに部品を足すか外したら、必ず呼ぶ
export function matchParts(box: Element): void {
    const isStacked = box.classList.contains(STACKED);
    if (isStacked || box.classList.contains(BESIDE)) box.classList.toggle(BESIDE, isStacked && box.querySelector(PARTS) !== null);
}

// 包みの中の並び。タスクの文字は包みの中にあり、分けた箱では題と続きのそれぞれに包みがある
const nodesIn = (part: HTMLElement): Node[] => [...(isLabel(part.firstChild) ? part.firstChild : part).childNodes];

// 続きの先頭の空白だけを、分けるときと同じく題の側に移す。差分で消えたまとまりが外れると、その後ろにあった空白が先頭に残る
function moveBlanks(title: HTMLElement, after: HTMLElement): void {
    if (isBlank([...title.childNodes])) return;
    const label = isLabel(after.firstChild) ? after.firstChild : null;
    const nodes = nodesIn(after);
    const rest = nodes.findIndex((node) => !isBlankText(node));
    (isLabel(title.firstChild) ? title.firstChild : title).append(...nodes.slice(0, rest < 0 ? nodes.length : rest));
    if (label !== null && !label.hasChildNodes()) label.remove();
}

function isInPlace(title: HTMLElement, after: HTMLElement): boolean {
    const kept = nodesIn(title);
    return titleLength([...kept, ...nodesIn(after)]) === kept.length && !isBlank([...after.childNodes]);
}

function split(box: HTMLElement, title: HTMLElement, line: HTMLElement): HTMLElement | null {
    const nodes = nodesIn(title);
    const kept = titleLength(nodes);
    const label = isLabel(title.firstChild) ? title.firstChild : null;
    const rest: Node[] = label === null ? nodes.slice(kept) : [...title.childNodes].slice(1);
    const moved = label === null ? [] : nodes.slice(kept);
    if (isBlank([...moved, ...rest])) return null;
    if (label !== null && kept === 0) rest.unshift(label);
    else if (label !== null && moved.length > 0) {
        const own = label.cloneNode(false) as HTMLElement;
        own.append(...moved);
        rest.unshift(own);
    }
    const after = document.createElement('div');
    after.className = `mdag-content ${AFTER}`;
    // まとめて渡すと、いったん別の入れ物に移してから入るので、1 つずつ移す
    for (const node of rest) after.append(node);
    line.after(after);
    box.classList.add(kept === 0 ? UNTITLED : PARTED);
    return after;
}

// 続きを内容の要素に戻す。元の内容では包みが隣り合うことはないので、隣り合った包みは、分けたときに 2 つにしたもの
function join(box: HTMLElement, title: HTMLElement, after: HTMLElement): void {
    const [last, first] = [title.lastChild, after.firstChild];
    if (isLabel(last) && isLabel(first)) {
        last.append(...first.childNodes);
        first.remove();
    }
    title.append(...after.childNodes);
    after.remove();
    box.classList.remove(PARTED, UNTITLED);
}

// 題の下に置いたタグの行。題の右に並べる図と、見えていない行では null
export function stackedLineOf(box: Element): HTMLElement | null {
    const line = box.classList.contains(STACKED) ? tagLineOf(box) : null;
    return line !== null && line.offsetWidth > 0 ? line : null;
}

export interface Measurable {
    getBoundingClientRect(): DOMRect;
}

// 題、題の下に見えているタグの行、続きを合わせたもの。1 つしかなければ、その要素そのもの
export function wholeContentOf(box: Element | undefined): Measurable | null {
    const title = box === undefined ? null : titleOf(box);
    if (box === undefined || title === null) return title;
    const [first = title, ...others] = [title, stackedLineOf(box), afterOf(box)].filter((part) => part !== null && part.firstChild !== null) as HTMLElement[];
    if (others.length === 0) return first;
    return {
        getBoundingClientRect: () => {
            const rects = [first, ...others].map((part) => part.getBoundingClientRect());
            const [left, top] = [Math.min(...rects.map((rect) => rect.left)), Math.min(...rects.map((rect) => rect.top))];
            const [right, bottom] = [Math.max(...rects.map((rect) => rect.right)), Math.max(...rects.map((rect) => rect.bottom))];
            return new DOMRect(left, top, right - left, bottom - top);
        },
    };
}

// 内容の要素のうち、消えたタグの行より前 (題) の並びと、その矩形。幅は、題だけを入れた要素と同じく、中の字と絵の幅にする
const nodesAbove = (title: HTMLElement, row: HTMLElement): Node[] => nodesIn(title).filter((node) => (node.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
const placeAbove = (title: HTMLElement, row: HTMLElement): Measurable => ({
    getBoundingClientRect: () => {
        const { left, top } = title.getBoundingClientRect();
        const rights = nodesAbove(title, row).flatMap((node) => {
            const range = document.createRange();
            if (node instanceof HTMLParagraphElement) range.selectNodeContents(node);
            else range.selectNode(node);
            return [...range.getClientRects()].map((rect) => rect.right);
        });
        return new DOMRect(left, top, Math.max(left, ...rights) - left, row.getBoundingClientRect().top - top);
    },
});

// 題の文字を書き直す所 (名前の入力欄を重ねる相手)。タグの行が題の下に見えていれば題だけで、見えていなければ内容の全部。
// 題がなければ emptyRow は true で、置く側が 1 行の高さにする
export function namePlaceOf(box: Element): { place: Measurable; emptyRow: boolean } | null {
    const title = titleOf(box);
    if (title === null) return null;
    const row = goneRowOf(box);
    if (stackedLineOf(box) !== null) return { place: row === null ? title : placeAbove(title, row), emptyRow: isBlank(row === null ? [...title.childNodes] : nodesAbove(title, row)) };
    return { place: wholeContentOf(box) ?? title, emptyRow: false };
}
