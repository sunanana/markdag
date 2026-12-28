// 描いてあるロゴの印 (本文の :alias: か、前に描いたロゴ) を、今の置き場の中身で描き直す。
// 要素は作り直さずに中身と属性だけを替えるので、要素に付けたほかの印 (クラス) は残る
import { iconMarkHtml, type IconRenderContext } from './icons';

// 原文の HTML で印と同じ形に書かれたものを、HTML に組み立てないようにする
const ALIAS = /^[a-z][a-z0-9_-]*$/;

export function redrawIconMark(mark: HTMLElement, context: IconRenderContext): void {
    const alias = mark.dataset.icon ?? '';
    if (!ALIAS.test(alias)) return;
    const holder = document.createElement('template');
    holder.innerHTML = iconMarkHtml(alias, context);
    const drawn = holder.content.firstElementChild;
    if (drawn === null) return;
    for (const name of mark.getAttributeNames()) if (name !== 'class' && !drawn.hasAttribute(name)) mark.removeAttribute(name);
    for (const { name, value } of drawn.attributes) if (name !== 'class') mark.setAttribute(name, value);
    mark.replaceChildren(...drawn.childNodes);
}

export function iconMark(alias: string, context: IconRenderContext): HTMLSpanElement {
    const mark = document.createElement('span');
    mark.className = 'mdag-icon';
    mark.dataset.icon = alias;
    mark.textContent = `:${alias}:`;
    redrawIconMark(mark, context);
    return mark;
}
