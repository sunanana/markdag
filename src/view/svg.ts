// SVG の要素を作る部品
const SVG_NS = 'http://www.w3.org/2000/svg';

export const svgElement = <K extends keyof SVGElementTagNameMap>(tag: K, className?: string): SVGElementTagNameMap[K] => {
    const element = document.createElementNS(SVG_NS, tag);
    if (className) element.setAttribute('class', className);
    return element;
};

// 線の終わりに付ける矢じり。色は返した要素の中の path に付ける
export function arrowMarker(id: string): SVGMarkerElement {
    const marker = svgElement('marker', 'mdag-arrow');
    marker.id = id;
    marker.setAttribute('viewBox', '0 0 8 8');
    marker.setAttribute('refX', '7');
    marker.setAttribute('refY', '4');
    // 既定の markerUnits は線の太さに比例するので、強調やホバーで矢じりまで大きくなる。
    // 図の座標で固定して、太さ 1.6 の線に付いていたときと同じ大きさのままにする
    marker.setAttribute('markerUnits', 'userSpaceOnUse');
    marker.setAttribute('markerWidth', String(7 * 1.6));
    marker.setAttribute('markerHeight', String(7 * 1.6));
    marker.setAttribute('orient', 'auto');
    const head = svgElement('path');
    head.setAttribute('d', 'M0,0L8,4L0,8z');
    marker.append(head);
    return marker;
}

// 層の中の並びをそろえるのに、前から順に 1 つずつ呼ぶ。element を previous のすぐあと (null なら層の先頭) に置き、もうそこにあれば
// 動かさない (動かすと、動画と埋め込みのページは読み直しになり、押している途中のクリックはなくなる)。
// 後ろから入れてはいけない。同じ name のラジオボタンと details、autofocus は、ページに入った順で結果が変わる
export function placeAfter(layer: Element, previous: Element | null, element: Element): void {
    const next = previous === null ? layer.firstElementChild : previous.nextElementSibling;
    if (next !== element) layer.insertBefore(element, next);
}

// 属性を書く (null なら外す)。値が変わらなければ書かない (書くだけで、線の層を描き直すブラウザがある)
export function writeAttribute(element: Element, name: string, value: string | null): void {
    if (element.getAttribute(name) === value) return;
    if (value === null) element.removeAttribute(name);
    else element.setAttribute(name, value);
}
