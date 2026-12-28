// 文字の印の要素と、それを DOM に足して、あとで取り除く部品。
// 戻すときは、足した要素を外し、分けた文字をつなぎ直す。あいだに別の処理が文字を包んだり (絵文字の印)、親を足したりしていてもよい
export const INSERTED = 'mdag-diff-ins';
export const DELETED = 'mdag-diff-del';
// 枠で囲む、新しい数式・画像・言語の変わったコード
export const FRAMED = 'mdag-diff-new';
// 囲みごと消えた中身 (段落、項目、行、マス、コード)
export const GONE = 'mdag-diff-gone';
// 語の印を付けられず、丸ごと枠で囲む部品
export const WHOLE = 'mdag-diff-whole';
// 増えたロゴ (見た目は元のまま)
export const NEW_LOGO = 'mdag-diff-logo';

// 印を付けずに、ぼかさないで残す中身
export const KEPT = 'mdag-diff-kept';

export type Undo = () => void;

function insertedSpan(): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = INSERTED;
    // Markdown の ins と del の要素とは見た目がぶつかるので使わず、読み上げの役割だけをそろえる
    span.setAttribute('role', 'insertion');
    return span;
}

export function deletedSpan(...content: Array<Node | string>): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = DELETED;
    span.setAttribute('role', 'deletion');
    span.dataset.diffOnly = '';
    span.append(...content);
    return span;
}

// 消えたものと前の文字の間の空白。これも前のドキュメントのものなので、消えた文字と同じく、検索と文字の選択から外す
export function goneSpace(): HTMLSpanElement {
    const span = document.createElement('span');
    span.dataset.diffOnly = '';
    span.append(' ');
    return span;
}

export function addClass(element: Element, name: string): Undo {
    const hadClass = element.hasAttribute('class');
    element.classList.add(name);
    return () => {
        element.classList.remove(name);
        if (!hadClass && element.getAttribute('class') === '') element.removeAttribute('class');
    };
}

export function insertBefore(parent: Node, added: Node, next: Node | null): Undo {
    parent.insertBefore(added, next);
    return () => {
        const { previousSibling, nextSibling } = added;
        added.parentNode?.removeChild(added);
        joinTexts(previousSibling, nextSibling);
    };
}

// 文字の from から to までを、印の要素 (既定は増えた文字) で包む。前の部分は元の文字のノードに残る
export function wrapText(node: Text, from: number, to: number, span: HTMLElement = insertedSpan()): Undo {
    if (to < node.length) node.splitText(to);
    const target = from > 0 ? node.splitText(from) : node;
    target.before(span);
    span.append(target);
    return () => {
        const { previousSibling, nextSibling } = span;
        span.replaceWith(...span.childNodes);
        joinTexts(nextSibling?.previousSibling ?? null, nextSibling);
        joinTexts(previousSibling, previousSibling?.nextSibling ?? null);
    };
}

function joinTexts(first: Node | null, second: Node | null): void {
    if (!(first instanceof Text) || !(second instanceof Text) || first.nextSibling !== second) return;
    first.appendData(second.data);
    second.remove();
}
