// 原文から来た HTML を、動かず、残像と移動のコピーの外に効かない形にする。
// 消えたノードの動画、埋め込み、スクリプト、スタイル、カスタム要素、入力欄が、消えたあとにまた動かないようにするため。
// ページにつながらない入れ物の中で開き (読み込みも、カスタム要素の登録も起こらない)、許可した要素と属性だけで作り直す
import { sanitizeSvg, svgCopy } from '../icons';

const ALLOWED = new Set([
    // 文字とその飾り。リンクは行き先を外して残す (色は同じで、押せない)
    'a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'cite', 'code', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'mark', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small',
    'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'br', 'hr',
    // 段落とまとまり、リスト、テーブル
    'address', 'article', 'aside', 'blockquote', 'center', 'div', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav',
    'p', 'pre', 'section', 'dd', 'dl', 'dt', 'li', 'ol', 'ul',
    'caption', 'col', 'colgroup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr',
    'img',
]);

const MATHML = 'http://www.w3.org/1998/Math/MathML';
const MATH = new Set([
    'annotation', 'math', 'menclose', 'mfrac', 'mi', 'mn', 'mo', 'mover', 'mpadded', 'mphantom', 'mroot', 'mrow', 'ms', 'mspace', 'msqrt', 'mstyle', 'msub',
    'msubsup', 'msup', 'mtable', 'mtd', 'mtext', 'mtr', 'munder', 'munderover', 'semantics',
]);
const MATH_ATTRIBUTES = [
    'accent', 'accentunder', 'columnalign', 'columnlines', 'columnspacing', 'depth', 'display', 'displaystyle', 'encoding', 'fence', 'height', 'linethickness', 'lspace',
    'mathbackground', 'mathcolor', 'mathsize', 'mathvariant', 'maxsize', 'minsize', 'notation', 'rowlines', 'rowspacing', 'rspace', 'scriptlevel', 'separator', 'stretchy',
    'voffset', 'width',
];

// 中身が画面に出ない要素。何も残さない
const UNSEEN = new Set(['base', 'datalist', 'head', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title']);

// 中の文字が画面に出ているのではない要素。要素の名前を残す
const EMBEDDED = new Set(['audio', 'canvas', 'embed', 'frame', 'frameset', 'iframe', 'input', 'meter', 'object', 'progress', 'select', 'textarea', 'video']);

const ATTRIBUTES: Record<string, string[]> = {
    img: ['src', 'alt', 'width', 'height'],
    ol: ['start', 'reversed', 'type'],
    li: ['value'],
    td: ['colspan', 'rowspan', 'align'],
    th: ['colspan', 'rowspan', 'align'],
    col: ['span', 'width'],
    colgroup: ['span', 'width'],
};

// 数式の飾りが使う style。外の画像を読めるものは入れない。位置は、数式の中でのずらし (relative) だけを通す
const MATH_STYLES = [
    'background-color', 'border-bottom-width', 'border-color', 'border-right-style', 'border-right-width', 'border-style', 'border-top-width', 'border-width', 'bottom', 'color',
    'height', 'left', 'margin-left', 'margin-right', 'margin-top', 'min-width', 'padding-left', 'position', 'top', 'vertical-align', 'width',
];

export function staticContent(html: string): DocumentFragment {
    const holder = document.createElement('template');
    holder.innerHTML = html;
    const fragment = document.createDocumentFragment();
    appendStatic(fragment, holder.content, false);
    return fragment;
}

function appendStatic(to: ParentNode & Node, from: Node, inMath: boolean): void {
    for (const child of from.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) to.appendChild(document.createTextNode(child.nodeValue ?? ''));
        else if (child.nodeType === Node.ELEMENT_NODE) appendElement(to, child as Element, inMath);
    }
}

function appendElement(to: ParentNode & Node, from: Element, inMath: boolean): void {
    const name = from.localName;
    const isMath = from.namespaceURI === MATHML;
    if (UNSEEN.has(name) || isHidden(from)) return;
    if (name === 'svg') {
        const svg = staticSvg(from);
        if (svg !== null) to.appendChild(svg);
        return;
    }
    if (isMath ? MATH.has(name) : ALLOWED.has(name)) {
        const element = isMath ? document.createElementNS(MATHML, name) : document.createElement(name);
        for (const attribute of isMath ? MATH_ATTRIBUTES : ['class', ...(ATTRIBUTES[name] ?? [])]) copyAttribute(from, element, attribute);
        const isKatex = inMath || from.classList.contains('katex') || from.classList.contains('katex-display');
        if (!isMath) copyStyles(from as HTMLElement, element as HTMLElement, isKatex ? MATH_STYLES : name === 'td' || name === 'th' ? ['text-align'] : []);
        // 本文のロゴの印は、描く側がロゴに差し替えるので、どのロゴかを残す。もう差し替えてあれば、塗りの目印も要る
        if (from.classList.contains('mdag-icon')) for (const attribute of ['data-icon', 'data-icon-color', 'data-icon-kind']) copyAttribute(from, element, attribute);
        appendStatic(element, from, isKatex);
        to.appendChild(element);
        return;
    }
    const inner = document.createDocumentFragment();
    if (!EMBEDDED.has(name)) appendStatic(inner, from, inMath);
    if (inner.textContent?.trim() || inner.querySelector('img, svg')) to.appendChild(inner);
    else to.appendChild(document.createTextNode(name));
}

// 前の図で画面に出ていなかった要素
function isHidden(element: Element): boolean {
    if (element.hasAttribute('hidden') || (element.localName === 'input' && element.getAttribute('type')?.toLowerCase() === 'hidden')) return true;
    return 'style' in element && (element as HTMLElement).style.display === 'none';
}

function copyAttribute(from: Element, to: Element, name: string): void {
    const value = from.getAttribute(name);
    if (value !== null) to.setAttribute(name, value);
}

function copyStyles(from: HTMLElement, to: HTMLElement, names: string[]): void {
    if (!from.hasAttribute('style')) return;
    for (const name of names) {
        const value = from.style.getPropertyValue(name);
        if (value !== '' && (name !== 'position' || value === 'relative')) to.style.setProperty(name, value);
    }
}

// SVG はロゴと同じ消毒を通す。消毒が外すルートの大きさとクラスは、図の中での大きさを保つために戻す
export function staticSvg(from: Element): Element | null {
    const clean = sanitizeSvg(from.outerHTML);
    if (clean === null) return null;
    const holder = document.createElement('template');
    holder.innerHTML = svgCopy(clean);
    const svg = holder.content.firstElementChild;
    if (!svg) return null;
    for (const name of ['width', 'height', 'class']) copyAttribute(from, svg, name);
    return document.importNode(svg, true);
}
